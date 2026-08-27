'use strict';

// PostToolUse hook: surface the withholding notice.
//
// The proxy cannot reach the CLI's stderr — it is on the far end of an HTTP
// connection — so it leaves a count in a file and this reads it back after the
// call. Without this an agent reads a filtered result as "this does not exist"
// and tells Ethan so. ADR-0002.
//
// Counts only, never identities.

const fs = require('fs');

const config = require('../src/config').load();

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => resolve(''));
  });
}

async function main() {
  const raw = await readStdin();
  let command = '';
  try {
    command = JSON.parse(raw).tool_input.command || '';
  } catch (_) {
    return 0;
  }
  if (!/\blogseq\b/.test(command)) return 0;

  let notice;
  try {
    notice = JSON.parse(fs.readFileSync(config.noticePath, 'utf8'));
  } catch (_) {
    return 0; // nothing was withheld, or the proxy never wrote one
  }

  // Only report a notice from this call, not a stale one from minutes ago.
  if (!notice.at || Date.now() - notice.at > 60000) return 0;
  if (!notice.withheldRows && !notice.withheldNodes && !notice.blankScoped) return 0;

  const parts = [];
  if (notice.withheldRows) parts.push(`${notice.withheldRows} result(s)`);
  if (notice.withheldNodes) parts.push(`${notice.withheldNodes} node(s)`);

  const said = [];
  if (parts.length) {
    said.push(`${parts.join(' and ')} withheld — outside the #creative scope.`);
  }
  // A query the proxy constrained before running it withholds nothing to count:
  // out-of-scope rows are never matched. Empty is the case worth saying out
  // loud, because the CLI renders it as `page-not-found` and an agent reasonably
  // reads that as absence.
  if (notice.blankScoped) {
    said.push(
      `${notice.blankScoped} quer${notice.blankScoped === 1 ? 'y' : 'ies'} ran against the ` +
      'in-scope set and matched nothing. Out-of-scope rows are never searched, so a ' +
      '"not found" here does not mean the page or block is absent from the graph.');
  }
  said.push('An empty or short result means "not in scope", not "does not exist".');

  process.stderr.write(`[scoped graph access] ${said.join(' ')}\n`);

  // Consume it so the next call does not re-report the same withholding.
  try { fs.unlinkSync(config.noticePath); } catch (_) { /* best effort */ }
  return 0;
}

main().then((code) => process.exit(code)).catch(() => process.exit(0));

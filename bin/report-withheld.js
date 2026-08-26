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
  if (!notice.withheldRows && !notice.withheldNodes) return 0;

  const parts = [];
  if (notice.withheldRows) parts.push(`${notice.withheldRows} result(s)`);
  if (notice.withheldNodes) parts.push(`${notice.withheldNodes} node(s)`);

  process.stderr.write(
    `[scoped graph access] ${parts.join(' and ')} withheld — outside the #creative scope. ` +
    `An empty or short result here means "not in scope", not "does not exist".\n`);

  // Consume it so the next call does not re-report the same withholding.
  try { fs.unlinkSync(config.noticePath); } catch (_) { /* best effort */ }
  return 0;
}

main().then((code) => process.exit(code)).catch(() => process.exit(0));

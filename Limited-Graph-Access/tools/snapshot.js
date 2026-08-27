'use strict';

// A state report for Ethan, not for the agent. Run it before a test run and
// again after; the difference between the two is what the session did.
//
// Deliberately unproxied: every graph read here bypasses `LOGSEQ_CLI_BASE_URL`
// so it reports the truth rather than the scoped view. That is the whole reason
// it is a separate tool and not something the agent can call.
//
//   node tools/snapshot.js [path-to-settings.json]

const fs = require('fs');
const http = require('http');
const { execFileSync } = require('child_process');

const config = require('../src/config').load();

const settingsPath = process.argv[2] || null;

function logseq(args) {
  const env = { ...process.env };
  delete env.LOGSEQ_CLI_BASE_URL; // see the graph, not the scoped view
  return execFileSync('logseq', args, {
    env,
    encoding: 'utf8',
    shell: true, // the Windows entry point is a .cmd shim
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function health() {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port: config.port, path: '/scope-health', timeout: 3000 },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
          catch (_) { resolve(null); }
        });
      });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

function workspaceChildren() {
  const q =
    '[:find ?c ?t :where [?p :block/title "Claude\'s Workspace"] ' +
    '[?c :block/parent ?p] [(get-else $ ?c :block/title "(untitled)") ?t]]';
  const out = logseq(['query', '--graph', config.graph, '--timeout-ms', '180000',
    '--query', JSON.stringify(q), '--output', 'json']);
  return JSON.parse(out).data.result;
}

// Which of the three wiring pieces a settings file actually carries. It broke
// once already when the project moved directories, and a silently unwired hook
// looks exactly like a working one until the agent is misled by a "not found".
function wiring(file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return { error: e.code === 'ENOENT' ? 'no such file' : e.message }; }

  const commands = []
    .concat(raw.hooks?.PreToolUse || [], raw.hooks?.PostToolUse || [])
    .flatMap((m) => (m.hooks || []).map((h) => h.command || ''));

  return {
    env: raw.env?.LOGSEQ_CLI_BASE_URL || null,
    ensureProxy: commands.some((c) => c.includes('ensure-proxy')),
    reportWithheld: commands.some((c) => c.includes('report-withheld')),
    missingFiles: commands
      .map((c) => (c.match(/"([^"]+\.js)"/) || [])[1])
      .filter((p) => p && !fs.existsSync(p)),
  };
}

function notice() {
  try {
    const n = JSON.parse(fs.readFileSync(config.noticePath, 'utf8'));
    const ageS = Math.round((Date.now() - n.at) / 1000);
    return { ...n, ageS, stale: ageS > 60 };
  } catch (_) { return null; }
}

async function main() {
  const lines = [];
  const say = (s) => lines.push(s);

  say(`graph      ${config.graph}`);

  const h = await health();
  say(h
    ? `proxy      up on ${config.port} → ${h.baseUrl || '(no upstream call yet)'}`
    : `proxy      DOWN on ${config.port} — the PreToolUse hook starts it on the first logseq call`);
  say(h
    ? `included   ${h.includedCount === null ? '(not computed until the first read)' : h.includedCount + ' nodes'}`
    : 'included   unknown');

  let children = [];
  try { children = workspaceChildren(); }
  catch (e) { say(`workspace  UNREADABLE — ${String(e.message).split('\n')[0]}`); }
  if (children.length || !lines[lines.length - 1].startsWith('workspace')) {
    say(`workspace  ${children.length} children of Claude's Workspace`);
    for (const [id, title] of children) say(`           ${id}  ${title}`);
  }

  const n = notice();
  say(n
    ? `notice     ${n.withheldNodes} node(s), ${n.withheldRows} row(s) over ${n.calls} call(s), ${n.ageS}s old${n.stale ? ' (stale — the hook did not consume it)' : ''}`
    : 'notice     none pending');

  if (settingsPath) {
    const w = wiring(settingsPath);
    say(`settings   ${settingsPath}`);
    if (w.error) say(`           ${w.error}`);
    else {
      say(`           LOGSEQ_CLI_BASE_URL  ${w.env || 'MISSING — the CLI will talk to the graph directly'}`);
      say(`           ensure-proxy hook    ${w.ensureProxy ? 'yes' : 'MISSING'}`);
      say(`           report-withheld hook ${w.reportWithheld ? 'yes' : 'MISSING — refusals will read as "not found"'}`);
      for (const p of w.missingFiles) say(`           BAD PATH: ${p}`);
    }
  }

  process.stdout.write(lines.join('\n') + '\n');
}

main().catch((e) => { process.stderr.write(`snapshot failed: ${e.message}\n`); process.exit(1); });

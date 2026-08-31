'use strict';

const { spawnSync } = require('child_process');

// The real CLI is Logseq.exe running logseq-cli.js with ELECTRON_RUN_AS_NODE.
// Spawning the .exe with an argument array means no shell is involved, so
// quotes, apostrophes and EDN in the arguments survive untouched.
function run(cfg, args, opts = {}) {
  const res = spawnSync(
    cfg.logseqExe,
    [cfg.logseqCli, ...args],
    {
      env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' }),
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      windowsHide: true,
      ...opts,
    }
  );
  if (res.error) {
    process.stderr.write(`return-filter: cannot run upstream CLI: ${res.error.message}\n`);
    process.exit(1);
  }
  return { code: res.status === null ? 1 : res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

// A query issued by the filter itself. Always JSON, always unfiltered — this
// is how the gate learns the graph, and it must not gate its own lookups.
function query(cfg, edn, inputs) {
  const args = ['query', '--graph', cfg.graph, '--output', 'json', '--timeout-ms', '180000', '--query', edn];
  if (inputs !== undefined) args.push('--inputs', inputs);
  const { code, stdout, stderr } = run(cfg, args);
  if (code !== 0) {
    process.stderr.write(`return-filter: internal query failed\n${stderr}`);
    process.exit(1);
  }
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch (e) {
    process.stderr.write(`return-filter: internal query returned unparseable JSON\n`);
    process.exit(1);
  }
  return parsed && parsed.data ? parsed.data.result : undefined;
}

module.exports = { run, query };

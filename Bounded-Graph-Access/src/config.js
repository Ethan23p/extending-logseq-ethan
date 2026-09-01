'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULTS = {
  // The real CLI, called directly so the shim never re-enters itself.
  // Taken from WindowsApps/logseq.cmd, which runs Logseq.exe as node.
  logseqExe: 'C:\\Logseq-DB-app\\Logseq.exe',
  logseqCli: 'C:\\Logseq-DB-app\\resources\\app.asar\\js\\logseq-cli.js',

  graph: 'Logseq-DB-Aurelius',

  // Seeds for the closure. Tags are matched on :block/name (lowercased title).
  includeTags: ['creative'],
  excludeTags: ['private'],

  // Writes may only touch this subtree. It is also folded into the read set,
  // so the agent can see what it has just written.
  workspacePage: "claude's workspace",

  cachePath: path.join(os.homedir(), '.bounded-graph-access-cache.json'),
};

function configPath() {
  if (process.env.BOUNDED_GRAPH_ACCESS_CONFIG) return process.env.BOUNDED_GRAPH_ACCESS_CONFIG;
  return path.join(os.homedir(), '.bounded-graph-access.json');
}

function load() {
  const p = configPath();
  let user = {};
  if (fs.existsSync(p)) {
    try {
      user = JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch (e) {
      // A malformed config must not silently fall back to defaults that may
      // be wider than intended.
      process.stderr.write(`bounded-graph-access: cannot parse ${p}: ${e.message}\n`);
      process.exit(1);
    }
  }
  return Object.assign({}, DEFAULTS, user);
}

module.exports = { load, DEFAULTS };

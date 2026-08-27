'use strict';

// Talking to the real db-worker-node server.
//
// Two things live here: finding it, and calling it. Both are needed because the
// proxy sits where the CLI's own discovery would have run — setting
// LOGSEQ_CLI_BASE_URL makes `ensure_server` short-circuit, so nothing else is
// going to work out the real port for us. See ADR-0002.

const http = require('http');
const fs = require('fs');
const path = require('path');
const transit = require('transit-js');
const edn = require('./edn');

const reader = transit.reader('json');
const writer = transit.writer('json');

const NEWLINE = /\r?\n/;

/**
 * Locate the real db-worker server for a graph.
 *
 * Its port is assigned per session — 58944 and 62041 were both observed on the
 * same graph and the same app two days apart — so this cannot be cached across
 * runs. The stable 12315 in the desktop app's API menu is a *different server*
 * (Electron, token-gated) that the CLI does not know exists.
 *
 * `~/logseq/server-list` holds one `<pid> <port>` line per running server, which
 * is where `logseq server list` gets its answer. Reading it directly avoids
 * spawning the CLI — which matters because `/c/Users/Ethan/bin/logseq` is a bash
 * script that Node cannot spawn on Windows without a shell.
 *
 * Which line belongs to which graph is not recorded, so each candidate is probed
 * with a trivial query for the graph we want; the server rejects a repo it is
 * not bound to.
 */
async function discover(graph, opts = {}) {
  const serverListPath = opts.serverListPath || defaultServerListPath();
  const probeTimeoutMs = opts.probeTimeoutMs || 5000;

  let raw;
  try {
    raw = fs.readFileSync(serverListPath, 'utf8');
  } catch (e) {
    throw new Error(
      `no server list at ${serverListPath} — is the Logseq desktop app running? (${e.code})`);
  }

  const ports = raw.split(NEWLINE)
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 2 && /^\d+$/.test(parts[1]))
    .map((parts) => Number(parts[1]));

  if (ports.length === 0) throw new Error(`${serverListPath} lists no running servers`);

  const probe = edn.read('[:find (count ?b) :where [?b :block/uuid]]');
  const failures = [];
  for (const port of ports) {
    const base = `http://127.0.0.1:${port}`;
    try {
      await query(base, graph, probe, [], { timeoutMs: probeTimeoutMs });
      return base;
    } catch (e) {
      failures.push(`  ${port}: ${e.message.slice(0, 120)}`);
    }
  }
  throw new Error(
    [`no running db-worker server serves graph "${graph}". Tried ${ports.join(', ')}.`]
      .concat(failures).join('\n'));
}

function defaultServerListPath() {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  return path.join(home, 'logseq', 'server-list');
}

/** POST one thread-api call to the real server and return the decoded result. */
function invoke(baseUrl, method, args, opts = {}) {
  const body = JSON.stringify({ method, argsTransit: writer.write(args) });
  return rawPost(baseUrl, body, opts.timeoutMs || 180000).then(({ status, text }) => {
    if (status !== 200) throw new Error(`upstream ${status}: ${text.slice(0, 300)}`);
    const parsed = JSON.parse(text);
    if (parsed.ok === false) throw new Error(`upstream reported failure: ${text.slice(0, 300)}`);
    return parsed.resultTransit === undefined ? null : reader.read(parsed.resultTransit);
  });
}

/** Run a Datascript query. Append `%` to `:in` when the built-in rules are wanted. */
function query(baseUrl, graph, queryForm, extraInputs, opts) {
  const repo = `logseq_db_${graph}`;
  return invoke(baseUrl, 'thread-api/q', [repo, [queryForm].concat(extraInputs || [])], opts);
}

function rawPost(baseUrl, body, timeoutMs) {
  const u = new URL('/v1/invoke', baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: u.hostname,
        port: u.port,
        path: u.pathname,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'content-length': Buffer.byteLength(body),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({
          status: res.statusCode,
          text: Buffer.concat(chunks).toString('utf8'),
        }));
      });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`upstream timed out after ${timeoutMs}ms`)));
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * The proxy runs with LOGSEQ_CLI_BASE_URL pointed at itself. Any `logseq`
 * subprocess would inherit that and dial the proxy — which is the proxy — so
 * anything shelling out must strip it first.
 */
function scrubbedEnv() {
  const env = { ...process.env };
  delete env.LOGSEQ_CLI_BASE_URL;
  return env;
}

module.exports = {
  discover, invoke, query, rawPost, scrubbedEnv, defaultServerListPath, reader, writer,
};

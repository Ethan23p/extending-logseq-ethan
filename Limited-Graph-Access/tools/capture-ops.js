'use strict';

// Capture real `apply-outliner-ops` payloads from the CLI.
//
// The write gate's op table was assembled by observation, which is how it came
// to check `move-blocks`'s destination and not its sources (RADAR §2). This
// records what the CLI actually sends, so the table can be checked against
// evidence rather than against a reading of `op.cljs`.
//
// A transparent proxy: every `/v1/invoke` is forwarded untouched and appended
// to a JSONL file. Point the CLI at it with LOGSEQ_CLI_BASE_URL and drive it
// against a scratch graph.
//
//   node tools/capture-ops.js --upstream http://127.0.0.1:64627 --out captured.jsonl
//
// Writes nothing to any graph itself. What it captures is whatever you run.

const http = require('http');
const fs = require('fs');
const path = require('path');
const transit = require('transit-js');
const tv = require('../src/tv');

const reader = transit.reader('json');

function parseArgs(argv) {
  const out = { port: 45190, upstream: null, out: null };
  for (let i = 2; i < argv.length; i += 1) {
    const [k, v] = [argv[i], argv[i + 1]];
    if (k === '--port') { out.port = Number(v); i += 1; }
    else if (k === '--upstream') { out.upstream = v; i += 1; }
    else if (k === '--out') { out.out = v; i += 1; }
  }
  if (!out.upstream) throw new Error('--upstream is required (see `logseq server list`)');
  if (!out.out) throw new Error('--out is required');
  return out;
}

const opts = parseArgs(process.argv);
const outPath = path.resolve(opts.out);
const upstream = new URL(opts.upstream);

/**
 * Transit decodes to maps and keywords that JSON.stringify flattens to nothing
 * useful. `tv.plain` is the same conversion the proxy's own tests use, so a
 * fixture reads the way an assertion will.
 */
function decode(argsTransit) {
  try {
    return tv.plain(reader.read(argsTransit));
  } catch (e) {
    return { undecodable: String(e && e.message) };
  }
}

function record(entry) {
  fs.appendFileSync(outPath, `${JSON.stringify(entry)}\n`);
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    let method = null;
    let argsTransit = null;
    try {
      const parsed = JSON.parse(body);
      method = parsed.method;
      argsTransit = parsed.argsTransit;
    } catch (_) { /* forward it anyway; the upstream can complain */ }

    if (method) {
      record({
        method,
        // Kept raw as well as decoded: the raw string is what the proxy sees on
        // the wire, and round-tripping it is itself worth testing.
        raw: argsTransit,
        args: argsTransit === undefined ? null : decode(argsTransit),
      });
      process.stderr.write(`  ${method}\n`);
    }

    const fwd = http.request({
      host: upstream.hostname,
      port: upstream.port,
      path: req.url,
      method: req.method,
      headers: { ...req.headers, host: `${upstream.hostname}:${upstream.port}` },
    }, (up) => {
      res.writeHead(up.statusCode, up.headers);
      up.pipe(res);
    });
    fwd.on('error', (e) => {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: `capture proxy: ${e.message}` }));
    });
    fwd.end(body);
  });
});

server.listen(opts.port, '127.0.0.1', () => {
  process.stderr.write(`capturing to ${outPath}, forwarding to ${upstream.origin}\n`);
});

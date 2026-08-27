'use strict';

// End-to-end: the real Logseq CLI, pointed at the proxy via LOGSEQ_CLI_BASE_URL,
// against the live graph.
//
// This is the only test that exercises the thing Ethan will actually use. It
// asserts on ids and counts, never on titles or bodies.
//
// Requires a running Logseq desktop app; skips cleanly without one.

const { test, after } = require('node:test');
const assert = require('node:assert');
const { execFile } = require('node:child_process');

const cfgModule = require('../src/config');
const { createProxy } = require('../src/proxy');
const upstream = require('../src/upstream');
const scopeModule = require('../src/scope');
const edn = require('../src/edn');
const tv = require('../src/tv');

const config = cfgModule.load({ port: 45181, idleTimeoutMs: 0 });
const PROXY_URL = `http://127.0.0.1:${config.port}`;

let proxy = null;
let baseUrl = null;
let computed = null;
let setupError = null;
let setupOnce = null;

function setup() {
  if (!setupOnce) {
    setupOnce = (async () => {
      try {
        baseUrl = await upstream.discover(config.graph);
        computed = await scopeModule.computeFor(baseUrl, config.graph, config);
        proxy = createProxy(config);
        await new Promise((resolve, reject) => {
          proxy.server.once('error', reject);
          proxy.server.listen(config.port, '127.0.0.1', resolve);
        });
      } catch (e) {
        setupError = e;
      }
    })();
  }
  return setupOnce;
}

after(() => { if (proxy) proxy.server.close(); });

const live = (name, fn) => test(name, async (t) => {
  await setup();
  if (setupError) {
    process.stderr.write(`[integration] skipping "${name}": ${setupError.message}\n`);
    return t.skip('no live graph');
  }
  return fn(t);
});

/**
 * Run the real CLI against a base URL.
 *
 * `logseq` on this machine is a bash script, so it cannot be spawned directly on
 * Windows — go through bash, which is how Claude invokes it anyway.
 */
function cli(args, baseUrlOverride) {
  const env = { ...process.env, LOGSEQ_CLI_BASE_URL: baseUrlOverride || PROXY_URL };
  return new Promise((resolve) => {
    execFile('bash', ['-lc', `logseq ${args}`], { env, timeout: 120000, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) => resolve({ err, stdout: stdout || '', stderr: stderr || '' }));
  });
}

const idsIn = (stdout) => (stdout.match(/^\[(\d+)/gm) || []).map((m) => Number(m.slice(1)));

live('a broad title search returns only in-scope nodes', async () => {
  const q = '[:find ?b ?t :where [?b :block/title ?t] [(clojure.string/includes? ?t "the")]]';
  const viaProxy = await cli(`query --graph ${config.graph} --timeout-ms 180000 --query '${q}'`);
  assert.ok(!viaProxy.err, `CLI failed: ${viaProxy.stderr}`);

  const returned = idsIn(viaProxy.stdout);
  assert.ok(returned.length > 0, 'the search should still find something');

  const leaked = returned.filter((id) => !computed.included.has(id));
  assert.deepStrictEqual(leaked, [], `${leaked.length} out-of-scope nodes came through`);
});

live('the same search unscoped returns strictly more', async () => {
  // Confirms the proxy is actually doing something, rather than the query
  // happening to be narrow.
  const q = '[:find ?b ?t :where [?b :block/title ?t] [(clojure.string/includes? ?t "the")]]';
  const direct = await cli(`query --graph ${config.graph} --timeout-ms 180000 --query '${q}'`, baseUrl);
  const viaProxy = await cli(`query --graph ${config.graph} --timeout-ms 180000 --query '${q}'`);

  const before = idsIn(direct.stdout).length;
  const afterCount = idsIn(viaProxy.stdout).length;
  assert.ok(before > afterCount,
    `expected the proxy to withhold something: ${before} unscoped vs ${afterCount} scoped`);
});

live('an aggregate counts the included set, not the graph', async () => {
  // RADAR §14, and the case that made clause injection correctness rather than
  // optimisation. A count has no row for the redactor to drop, so before
  // injection this returned the whole graph — 50,297 against 334 included. It is
  // a wrong answer to an ordinary question before it is a disclosure.
  const q = '[:find (count ?b) :where [?b :block/title ?t]]';
  const viaProxy = await cli(`query --graph ${config.graph} --timeout-ms 180000 --query '${q}'`);
  assert.ok(!viaProxy.err, `CLI failed: ${viaProxy.stderr}`);

  const counted = Number((viaProxy.stdout.match(/\[(\d+)\]/) || [])[1]);
  assert.ok(Number.isFinite(counted), `no count in output: ${viaProxy.stdout.slice(0, 200)}`);
  assert.ok(counted <= computed.included.size,
    `counted ${counted} against an included set of ${computed.included.size}`);
});

live('a value-only projection returns in-scope content rather than nothing', async () => {
  // The other half of what injection buys. `[:find ?t …]` holds no id to check,
  // so post-filtering alone drops every row — correct, and useless for the
  // browsing Ethan asked not to lose. Constraining ?b makes the titles provably
  // in-scope, so they can come back.
  const q = '[:find ?t :where [?b :block/title ?t]]';
  const viaProxy = await cli(`query --graph ${config.graph} --timeout-ms 180000 --query '${q}'`);
  assert.ok(!viaProxy.err, `CLI failed: ${viaProxy.stderr}`);

  const rows = viaProxy.stdout.split('\n').filter((l) => l.trim().startsWith('['));
  assert.ok(rows.length > 0, 'the projection should return something');
  assert.ok(rows.length <= computed.included.size,
    `${rows.length} rows against an included set of ${computed.included.size}`);
});

live('a reverse-pull cannot walk out of scope', async () => {
  // The escape ADR-0002 was written around: `pull` traverses edges `:where`
  // never constrained, so a legitimately-scoped page drags in every sibling.
  const seed = [...computed.includedByAssociation][0];
  const q = `[:find (pull ?p [:db/id {:block/_page [:db/id]}]) ` +
            `:where [?b :block/parent ?p] [(= ?b ${seed})]]`;
  const viaProxy = await cli(`query --graph ${config.graph} --timeout-ms 180000 --query '${q}'`);
  assert.ok(!viaProxy.err, `CLI failed: ${viaProxy.stderr}`);

  const ids = (viaProxy.stdout.match(/:db\/id (\d+)/g) || []).map((m) => Number(m.split(' ')[1]));
  const leaked = ids.filter((id) => !computed.included.has(id));
  assert.deepStrictEqual(leaked, [],
    `reverse-pull leaked ${leaked.length} out-of-scope nodes`);
});

live('bulk export methods are refused', async () => {
  const res = await fetch(`${PROXY_URL}/v1/invoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method: 'thread-api/export-edn', argsTransit: '[]' }),
  });
  assert.strictEqual(res.status, 403);
  const body = await res.json();
  assert.match(body.error, /not available through the scoped proxy/);
});

live('an unparseable request fails loudly rather than passing through', async () => {
  const res = await fetch(`${PROXY_URL}/v1/invoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: 'not json at all',
  });
  assert.strictEqual(res.status, 400);
});

live('the withheld count is reported, and never says which', async () => {
  const q = '[:find ?b ?t :where [?b :block/title ?t] [(clojure.string/includes? ?t "the")]]';
  await cli(`query --graph ${config.graph} --timeout-ms 180000 --query '${q}'`);

  const notice = JSON.parse(require('fs').readFileSync(config.noticePath, 'utf8'));
  assert.ok(notice.withheldRows > 0, 'something should have been withheld');
  const serialised = JSON.stringify(notice);
  assert.ok(!/\bids?\b/i.test(serialised) && !Array.isArray(notice.withheld),
    'the notice must carry counts only, never node identities');
});

live('scope is recomputed when the graph changes, not served stale', async () => {
  const scopeA = await proxy.currentIncluded();
  // Forcing a different probe value stands in for an edit; the point is that a
  // changed probe triggers recomputation rather than the cache being trusted.
  proxy.state.maxUpdated = -1;
  const scopeB = await proxy.currentIncluded();
  assert.strictEqual(scopeB.size, scopeA.size, 'recomputation should be deterministic');
  assert.notStrictEqual(proxy.state.maxUpdated, -1, 'the probe value must be refreshed');
});

live('a constrained query that matches nothing says so', async () => {
  // Pattern 1 withholds nothing to count: out-of-scope rows are never matched,
  // so the notice went silent exactly where it is needed — an empty result the
  // CLI renders as `page-not-found`. Without this the agent reads scope as
  // absence, which is the v0.1 failure that cost the most time.
  const fs = require('fs');
  try { fs.unlinkSync(config.noticePath); } catch (_) { /* already absent */ }

  // A title no in-scope node carries, so the constrained query matches nothing.
  const q = '[:find ?b :where [?b :block/title "\u2205 not a title in this graph \u2205"]]';
  await cli(`query --graph ${config.graph} --timeout-ms 180000 --query '${q}'`);

  const notice = JSON.parse(fs.readFileSync(config.noticePath, 'utf8'));
  assert.strictEqual(notice.blankScoped, 1, 'an empty constrained result should be announced');
  assert.strictEqual(notice.withheldRows, 0, 'nothing was withheld — there was nothing to withhold');
});

live('an ordinary in-scope query stays quiet', async () => {
  // The counterpart, and the reason only the empty case is reported: a line on
  // every query is wallpaper, and an agent that skips the line is back to
  // silent filtering.
  const fs = require('fs');
  try { fs.unlinkSync(config.noticePath); } catch (_) { /* already absent */ }

  const q = '[:find (count ?b) :where [?b :block/title ?t]]';
  await cli(`query --graph ${config.graph} --timeout-ms 180000 --query '${q}'`);

  assert.ok(!fs.existsSync(config.noticePath), 'a query that answered in scope should raise no notice');
});

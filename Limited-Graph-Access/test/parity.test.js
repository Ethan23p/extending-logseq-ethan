'use strict';

// Parity between our JS closure and what Logseq itself reports.
//
// ADR-0006 trades Logseq's recursive `parent` / `tags` / `class-extends` rules
// for a closure we compute ourselves, because it is ~10x faster. The price is
// that we now own a reimplementation of Logseq's semantics. This file is what
// keeps that honest: if it fails, believe Logseq and fix src/scope.js.
//
// Every assertion here is over ids and counts. Nothing pulls titles or bodies,
// so running the suite never brings withheld content into anyone's context.
//
// Requires a running Logseq desktop app; skips cleanly without one.

const { test } = require('node:test');
const assert = require('node:assert');

const upstream = require('../src/upstream');
const scopeModule = require('../src/scope');
const cfgModule = require('../src/config');
const edn = require('../src/edn');
const tv = require('../src/tv');

const config = cfgModule.load();
let baseUrl = null;
let computed = null;
let setupError = null;
let setupOnce = null;

/**
 * Connect and compute once, lazily.
 *
 * Deliberately not a `before` hook: node:test evaluates a test's `skip` option
 * when the test is *defined*, which happens before any hook runs — so a
 * hook-assigned flag skips every test unconditionally and the suite passes
 * green while testing nothing.
 */
function setup() {
  if (!setupOnce) {
    setupOnce = (async () => {
      try {
        baseUrl = await upstream.discover(config.graph);
        computed = await scopeModule.computeFor(baseUrl, config.graph, config);
      } catch (e) {
        setupError = e;
      }
    })();
  }
  return setupOnce;
}

const live = (name, fn) => test(name, async (t) => {
  await setup();
  if (setupError) {
    process.stderr.write(`[parity] skipping "${name}": ${setupError.message}\n`);
    return t.skip('no live graph');
  }
  return fn(t);
});

const ask = (queryEdn) => upstream.query(baseUrl, config.graph, edn.read(queryEdn), []);
const setLit = (ids) => `#{${[...ids].join(' ')}}`;

/**
 * Expand tag ids through `class-extends`, independently of src/scope.js.
 *
 * Deliberately a second implementation rather than a call into the code under
 * test — a shared helper would agree with itself no matter how wrong it was.
 */
async function effectiveTagIds(rootIds) {
  const edges = tv.rows(await ask('[:find ?c ?p :where [?c :logseq.property.class/extends ?p]]'));
  const out = new Set(rootIds);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [sub, sup] of edges) {
      if (out.has(sup) && !out.has(sub)) { out.add(sub); grew = true; }
    }
  }
  return out;
}

async function allowTagRootIds() {
  const lits = config.allowTags.map((t) => JSON.stringify(t)).join(' ');
  return tv.col0(await ask(
    `[:find ?t :where [?t :block/title ?title] [(contains? #{${lits}} ?title)]]`));
}

live('explicit allow set matches a direct :block/tags query, extends included', async () => {
  const roots = await allowTagRootIds();
  assert.ok(roots.length > 0, 'allow tags must resolve to at least one tag node');

  const effective = await effectiveTagIds(roots);
  const tagged = new Set(tv.col0(await ask(
    `[:find ?b :where [?b :block/tags ?t] [(contains? ${setLit(effective)} ?t)]]`)));

  // Logseq's own `tags` rule carries `[(missing? $ ?b :block/link)]`; ours skips
  // link nodes for the same reason, so compare like for like.
  const linkNodes = new Set(computed.linkTargets.keys());
  const expected = [...tagged].filter((id) => !linkNodes.has(id)).sort((a, b) => a - b);

  // The workspace root is seeded by *title*, not by tag, so it is not part of
  // the tag mechanism this test asserts. Subtract it rather than widen the
  // comparison query — widening would let a tag-matching bug hide behind it.
  const byTag = [...computed.explicitAllow]
    .filter((id) => !computed.workspaceSeed.has(id))
    .sort((a, b) => a - b);

  assert.deepStrictEqual(byTag, expected,
    'explicit allow set diverged from what the database reports');
});

live('descendant closure contains every direct child of every seed', async () => {
  const seeds = [...computed.explicitAllow];
  assert.ok(seeds.length > 0, 'the graph must have at least one allow seed to compare');

  const children = tv.col0(await ask(
    `[:find ?c :where [?c :block/parent ?p] [(contains? ${setLit(seeds)} ?p)]]`));

  for (const child of children) {
    assert.ok(computed.allowClosure.has(child),
      `node ${child} is a direct child of a seed but missing from our closure`);
  }
});

live('descendant closure agrees with the database one level below itself', async () => {
  // Walking the whole closure through the database would need the recursive rule
  // this file exists to avoid depending on. Instead: every child of a node in the
  // closure must itself be in the closure. That is the closure property, and it
  // catches a truncated walk.
  const closure = [...computed.allowClosure];
  const children = tv.col0(await ask(
    `[:find ?c :where [?c :block/parent ?p] [(contains? ${setLit(closure)} ?p)]]`));

  const escaped = children.filter((c) => !computed.allowClosure.has(c));
  assert.deepStrictEqual(escaped, [],
    `${escaped.length} children of in-closure nodes are missing from the closure`);
});

live('the scope set never intersects the deny closure', async () => {
  // The single invariant the whole project exists to hold.
  const overlap = [...computed.scope].filter((id) => computed.denyClosure.has(id));
  assert.strictEqual(overlap.length, 0,
    `${overlap.length} nodes are in both the scope set and the deny closure`);
});

live('the deny closure dwarfs its non-recursive form', async () => {
  // The durable check from ADR-0004. Exact counts drift daily — every figure
  // moved within two days — but omitting the recursive step over referring
  // nodes' descendants collapses the deny set roughly five-fold. Counts only.
  if (!config.denyNodes.length) return;
  const lits = setLit(config.denyNodes);

  // Two Datalog details, both of which cost a debugging round: `or` requires
  // every clause to bind the same free vars (hence or-join), and `contains?` is
  // a predicate over an already-bound var, so each branch must bind ?b itself.
  const shallow = tv.scalar(await ask(
    `[:find (count ?b) :where (or-join [?b] ` +
    `(and [?b :block/uuid] [(contains? ${lits} ?b)]) ` +
    `(and [?b :block/refs ?d] [(contains? ${lits} ?d)]))]`)) || 0;

  assert.ok(computed.denyClosure.size > shallow * 3,
    `deny closure (${computed.denyClosure.size}) should dwarf its non-recursive ` +
    `form (${shallow}); if they are close, the recursive step is missing`);
});

live('every link node in scope has its target in scope', async () => {
  for (const [node, target] of computed.linkTargets) {
    if (computed.scope.has(node)) {
      assert.ok(computed.scope.has(target),
        `link node ${node} is exposed but its target ${target} is not`);
    }
  }
});

live('no node in scope has a denied ancestor without being explicitly allowed', async () => {
  const parentOf = new Map(tv.rows(await ask('[:find ?c ?p :where [?c :block/parent ?p]]')));
  for (const node of computed.scope) {
    if (computed.explicitAllow.has(node)) continue;
    const seen = new Set();
    let cursor = parentOf.get(node);
    while (cursor !== undefined && !seen.has(cursor)) {
      seen.add(cursor);
      assert.ok(!computed.denyClosure.has(cursor),
        `node ${node} is in scope but has denied ancestor ${cursor}`);
      cursor = parentOf.get(cursor);
    }
  }
});

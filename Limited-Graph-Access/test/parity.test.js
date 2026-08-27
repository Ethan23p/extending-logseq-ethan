'use strict';

// Parity between our JS closure and what Logseq itself reports.
//
// ADR-0006 trades Logseq's recursive `parent` / `tags` / `class-extends` rules
// for a closure we compute ourselves, because it is ~10x faster. The price is
// that we now own a reimplementation of Logseq's semantics. This file is what
// keeps that honest: if it fails, believe Logseq and fix src/scope.js.
//
// Every assertion here is over ids and counts. Nothing pulls titles or bodies,
// so running the suite never brings excluded content into anyone's context.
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
 * Widen node ids through `extends`, independently of src/scope.js.
 *
 * Deliberately a second implementation rather than a call into the code under
 * test — a shared helper would agree with itself no matter how wrong it was.
 */
async function widenByExtends(rootIds) {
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

async function idsTitled(titles) {
  const lits = titles.map((t) => JSON.stringify(t)).join(' ');
  return tv.col0(await ask(
    `[:find ?t :where [?t :block/title ?title] [(contains? #{${lits}} ?title)]]`));
}

live('inclusion by association matches a direct :block/refs query, extends included', async () => {
  const roots = await idsTitled(config.inclusionTargets);
  assert.ok(roots.length > 0, 'inclusion targets must resolve to at least one node');

  // The workspace is an inclusion target too, and not incidentally: ADR-0007
  // seeds it because the CLI resolves a write target with a read first, so an
  // excluded workspace makes every permitted write fail as `target-not-found`.
  // A node that references the workspace is therefore included by association
  // exactly as one referencing `creative` is — two such nodes exist on this
  // graph, and an earlier version of this test read them as a divergence.
  const workspace = await idsTitled(config.workspaceTargets);
  const widened = await widenByExtends([...roots, ...workspace]);
  const associated = new Set(tv.col0(await ask(
    `[:find ?b :where [?b :block/refs ?t] [(contains? ${setLit(widened)} ?t)]]`)));

  // Logseq's own rules carry `[(missing? $ ?b :block/link)]`; ours skips link
  // nodes for the same reason, so compare like for like.
  const linkNodes = new Set(computed.linkTargets.keys());
  // The seeds themselves enter by title rather than by association, so add them
  // to the expectation rather than subtracting them from ours — subtracting
  // would let a matching bug hide behind them.
  const expected = [...new Set([...associated, ...workspace])]
    .filter((id) => !linkNodes.has(id)).sort((a, b) => a - b);
  const ours = [...computed.includedByAssociation].sort((a, b) => a - b);

  assert.deepStrictEqual(ours, expected,
    'inclusion by association diverged from what the database reports');
});

live('exclusion by association matches its own :block/refs query', async () => {
  // Symmetry is the v0.2 claim; this is where it gets checked rather than
  // asserted. Same query shape, different target set.
  const widened = await widenByExtends(await idsTitled(config.exclusionTargets));
  const associated = new Set(tv.col0(await ask(
    `[:find ?b :where [?b :block/refs ?t] [(contains? ${setLit(widened)} ?t)]]`)));

  const linkNodes = new Set(computed.linkTargets.keys());
  const expected = [...associated].filter((id) => !linkNodes.has(id)).sort((a, b) => a - b);
  const ours = [...computed.excludedByAssociation].sort((a, b) => a - b);

  assert.deepStrictEqual(ours, expected,
    'exclusion by association diverged from what the database reports');
});

live('the downward closure agrees with the database one level below itself', async () => {
  // Walking the whole closure through the database would need the recursive rule
  // this file exists to avoid depending on. Instead: every child of a node in the
  // closure must itself be in the closure. That is the closure property, and it
  // catches a truncated walk.
  const closure = [...computed.includedByAncestry];
  assert.ok(closure.length > 0, 'the graph must have something included to compare');

  const children = tv.col0(await ask(
    `[:find ?c :where [?c :block/parent ?p] [(contains? ${setLit(closure)} ?p)]]`));
  const escapedChildren = children.filter((c) => !computed.includedByAncestry.has(c));
  assert.deepStrictEqual(escapedChildren, [],
    `${escapedChildren.length} children of in-closure nodes are missing from the closure`);
});

live('the closure reaches residents, not just descendants', async () => {
  // `page` is a one-step shortcut past the parent chain — 43,741 nodes on this
  // graph sit deeper than one parent step below their page. A closure that
  // walked only `parent` would pass the test above and still miss them.
  const closure = [...computed.includedByAncestry];
  const residents = tv.col0(await ask(
    `[:find ?b :where [?b :block/page ?p] [(contains? ${setLit(closure)} ?p)]]`));

  const escaped = residents.filter((r) => !computed.includedByAncestry.has(r));
  assert.deepStrictEqual(escaped, [],
    `${escaped.length} residents of in-closure pages are missing from the closure`);
});

live('the included set never intersects exclusion', async () => {
  // The single invariant the whole project exists to hold.
  const overlap = [...computed.included].filter(
    (id) => computed.excludedByAssociation.has(id) || computed.excludedByAncestry.has(id));
  assert.strictEqual(overlap.length, 0,
    `${overlap.length} nodes are both included and excluded`);
});

live('every included link node has its target included', async () => {
  for (const [node, target] of computed.linkTargets) {
    if (computed.included.has(node)) {
      assert.ok(computed.included.has(target),
        `link node ${node} crosses but its target ${target} does not`);
    }
  }
});

live('no included node has an excluded ancestor unless included by association', async () => {
  const parentOf = new Map(tv.rows(await ask('[:find ?c ?p :where [?c :block/parent ?p]]')));
  for (const node of computed.included) {
    if (computed.includedByAssociation.has(node)) continue;
    const seen = new Set();
    let cursor = parentOf.get(node);
    while (cursor !== undefined && !seen.has(cursor)) {
      seen.add(cursor);
      assert.ok(!computed.excludedByAssociation.has(cursor),
        `node ${node} is included but has excluded ancestor ${cursor}`);
      cursor = parentOf.get(cursor);
    }
  }
});

live('tag-role nodes are included, and are not a hole in exclusion', async () => {
  const tagNodes = tv.col0(await ask(
    '[:find ?b :where [?b :block/tags ?t] [?t :db/ident :logseq.class/Tag]]'));
  assert.ok(tagNodes.length > 0, 'the graph must have tags for this to mean anything');

  for (const id of tagNodes) {
    const excluded = computed.excludedByAssociation.has(id) || computed.excludedByAncestry.has(id);
    assert.strictEqual(computed.included.has(id), !excluded,
      `tag node ${id} should be included exactly when it is not excluded`);
  }
});

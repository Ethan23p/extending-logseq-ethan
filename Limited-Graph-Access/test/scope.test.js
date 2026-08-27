'use strict';

// Unit tests for the precedence table in ADR-0004, against synthetic fixtures.
// No live graph, and deliberately no personal tags — the mechanism is what is
// under test, so harmless names stand in for the real policy.

const { test } = require('node:test');
const assert = require('node:assert');
const scope = require('../src/scope');

const TAG_ALLOW = 100;
const TAG_DENY = 200;
const TAG_SUB = 101; // extends TAG_ALLOW

function fixture(over = {}) {
  return {
    tagEdges: [],
    extendsEdges: [],
    parentEdges: [],
    linkEdges: [],
    allowTagNodes: [TAG_ALLOW],
    denyTagNodes: [TAG_DENY],
    refNodes: [],
    maxUpdated: 1,
    ...over,
  };
}
const config = { denyNodes: [] };

test('rule 5: an untagged node is withheld by default', () => {
  const r = scope.compute(fixture({ parentEdges: [[2, 1]] }), config);
  assert.strictEqual(r.scope.has(1), false);
  assert.strictEqual(r.scope.has(2), false);
});

test('rule 2 + descent: a tagged node exposes itself and its descendants', () => {
  const r = scope.compute(fixture({
    tagEdges: [[1, TAG_ALLOW]],
    parentEdges: [[2, 1], [3, 2]],
  }), config);
  assert.ok(r.scope.has(1), 'seed');
  assert.ok(r.scope.has(2), 'child');
  assert.ok(r.scope.has(3), 'grandchild');
});

test('a seed does not expose its siblings', () => {
  const r = scope.compute(fixture({
    tagEdges: [[2, TAG_ALLOW]],
    parentEdges: [[2, 1], [3, 1]],
  }), config);
  assert.ok(r.scope.has(2), 'the seed itself');
  assert.strictEqual(r.scope.has(3), false, 'the untagged sibling stays withheld');
});

test('rule 1 beats rule 3: an explicit deny inside an allowed subtree is withheld', () => {
  const r = scope.compute(fixture({
    tagEdges: [[1, TAG_ALLOW], [2, TAG_DENY]],
    parentEdges: [[2, 1], [3, 2]],
  }), config);
  assert.ok(r.scope.has(1));
  assert.strictEqual(r.scope.has(2), false, 'explicitly denied');
  assert.strictEqual(r.scope.has(3), false, 'and its descendants');
});

test('rule 2 beats rule 3: an explicit allow inside a denied subtree stays exposed', () => {
  // This is the case ADR-0004 calls load-bearing — it reconciles the two
  // statements that otherwise conflict.
  const r = scope.compute(fixture({
    tagEdges: [[1, TAG_DENY], [2, TAG_ALLOW]],
    parentEdges: [[2, 1]],
  }), config);
  assert.strictEqual(r.scope.has(1), false, 'the denied ancestor');
  assert.ok(r.scope.has(2), 'the explicitly allowed node beneath it');
});

test('rule 3 beats rule 4: denied ancestor wins over allowed ancestor', () => {
  const r = scope.compute(fixture({
    tagEdges: [[1, TAG_ALLOW], [2, TAG_DENY]],
    parentEdges: [[2, 1], [3, 2]],
  }), config);
  assert.strictEqual(r.scope.has(3), false,
    'a node beneath both an allowed and a denied ancestor is withheld');
});

test('class-extends: a subtag inherits its parent tag membership', () => {
  const r = scope.compute(fixture({
    tagEdges: [[1, TAG_SUB]],
    extendsEdges: [[TAG_SUB, TAG_ALLOW]],
  }), config);
  assert.ok(r.scope.has(1), 'tagged with a tag extending an allow tag');
});

test('deny nodes bring in referrers and the referrers\' descendants', () => {
  // Part 4 of the four-part rule. Omitting it is what would leave 397 of the
  // 491 diary nodes exposed on the live graph.
  const r = scope.compute(fixture({
    tagEdges: [[1, TAG_ALLOW]],
    parentEdges: [[2, 1], [3, 2]],
    refNodes: [2],
  }), { denyNodes: [999] });
  assert.ok(r.scope.has(1));
  assert.strictEqual(r.scope.has(2), false, 'the referring node');
  assert.strictEqual(r.scope.has(3), false, 'and its descendants');
});

test('link nodes are judged by their target, not themselves', () => {
  // A link node has an empty title and borrows content from elsewhere. In scope
  // by descent but pointing at withheld content, it must not survive.
  const r = scope.compute(fixture({
    tagEdges: [[1, TAG_ALLOW]],
    parentEdges: [[2, 1]],
    linkEdges: [[2, 500]], // node 2 borrows from 500, which is nowhere near scope
  }), config);
  assert.ok(r.scope.has(1));
  assert.strictEqual(r.scope.has(2), false, 'link node whose target is withheld');
});

test('a link node survives when its target is in scope', () => {
  const r = scope.compute(fixture({
    tagEdges: [[1, TAG_ALLOW]],
    parentEdges: [[2, 1], [3, 1]],
    linkEdges: [[2, 3]],
  }), config);
  assert.ok(r.scope.has(2), 'target 3 is in scope, so the link node is too');
});

test('ancestor context exposes the chain above an exposed node', () => {
  const r = scope.compute(fixture({
    tagEdges: [[3, TAG_ALLOW]],
    parentEdges: [[3, 2], [2, 1]],
  }), config);
  assert.ok(r.scope.has(3), 'the seed');
  assert.ok(r.scope.has(2), 'its parent, for legibility');
  assert.ok(r.scope.has(1), 'and the root');
});

test('ancestor context is dropped entirely when any ancestor is denied', () => {
  const r = scope.compute(fixture({
    tagEdges: [[3, TAG_ALLOW], [2, TAG_DENY]],
    parentEdges: [[3, 2], [2, 1]],
  }), config);
  assert.ok(r.scope.has(3), 'the node stays exposed');
  assert.strictEqual(r.scope.has(2), false, 'the denied ancestor is not emitted');
  assert.strictEqual(r.scope.has(1), false,
    'and neither is the rest of the chain — no partial chains');
  assert.ok(r.orphaned.has(3), 'the omission is recorded so it can be reported');
});

test('a parent cycle does not hang the ancestor walk', () => {
  const r = scope.compute(fixture({
    tagEdges: [[1, TAG_ALLOW]],
    parentEdges: [[1, 2], [2, 1]],
  }), config);
  assert.ok(r.scope.has(1));
});

// --- the workspace root is readable, matched by title not by tag ---
//
// Verified end-to-end on a scratch graph before this test existed: with the
// workspace outside the scope set, `upsert block --target-id <in workspace>`
// fails with `target-not-found`. The CLI reads the target to resolve it, that
// read is redacted to nothing, and the write gate is never reached. Read and
// write scoping have to agree about the workspace or the write rule is unusable.

const WS_ROOT = 300;

test('the workspace root and its descendants are readable', () => {
  const r = scope.compute(fixture({
    workspaceRootNodes: [WS_ROOT],
    parentEdges: [[301, WS_ROOT], [302, 301]],
  }), config);
  assert.ok(r.scope.has(WS_ROOT), 'the root itself');
  assert.ok(r.scope.has(301), 'a block written under it');
  assert.ok(r.scope.has(302), 'and deeper');
});

test('nodes tagged with the workspace root are readable too', () => {
  // Whether Ethan models the workspace as a page or as a tag, both shapes work.
  const r = scope.compute(fixture({
    workspaceRootNodes: [WS_ROOT],
    tagEdges: [[310, WS_ROOT]],
    parentEdges: [[311, 310]],
  }), config);
  assert.ok(r.scope.has(310), 'tagged with the workspace root');
  assert.ok(r.scope.has(311), 'its child');
});

test('the workspace does not become a hole in the deny policy', () => {
  // A denied node that happens to sit under the workspace stays denied: rule 1
  // beats the workspace seed, exactly as it beats an allow tag.
  const r = scope.compute(fixture({
    workspaceRootNodes: [WS_ROOT],
    tagEdges: [[321, TAG_DENY]],
    parentEdges: [[321, WS_ROOT], [322, 321]],
  }), config);
  assert.ok(r.scope.has(WS_ROOT));
  assert.strictEqual(r.scope.has(321), false, 'explicitly denied');
  assert.strictEqual(r.scope.has(322), false, 'and its descendants');
});

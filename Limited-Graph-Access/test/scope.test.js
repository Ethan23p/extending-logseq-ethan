'use strict';

// Unit tests for the precedence table in ADR-0007, against synthetic fixtures.
// No live graph, and deliberately no personal names — the mechanism is what is
// under test, so harmless stand-ins carry the real policy's shape.
//
// Association is one relationship here, as it is in the model: `associationEdges`
// covers tagging, referencing and linking alike, because storage folds all three
// into `:block/refs` before anything reads them.

const { test } = require('node:test');
const assert = require('node:assert');
const scope = require('../src/scope');

const INCLUDE = 100;
const EXCLUDE = 200;
const SPECIALISATION = 101; // extends INCLUDE
const WORKSPACE = 300;
const TAG_ROLE = 400;       // a node holding the tag role

function fixture(over = {}) {
  return {
    associationEdges: [],
    extendsEdges: [],
    parentEdges: [],
    pageEdges: [],
    linkEdges: [],
    tagRoleNodes: [],
    inclusionNodes: [INCLUDE],
    exclusionNodes: [EXCLUDE],
    workspaceNodes: [],
    maxUpdated: 1,
    ...over,
  };
}

// --- the five rules ---

test('rule 5: a node associated with nothing is excluded by default', () => {
  const r = scope.compute(fixture({ parentEdges: [[2, 1]] }));
  assert.strictEqual(r.included.has(1), false);
  assert.strictEqual(r.included.has(2), false);
});

test('rule 2 and 4: association includes the node and its descendants', () => {
  const r = scope.compute(fixture({
    associationEdges: [[1, INCLUDE]],
    parentEdges: [[2, 1], [3, 2]],
  }));
  assert.ok(r.included.has(1), 'the associated node');
  assert.ok(r.included.has(2), 'its descendant');
  assert.ok(r.included.has(3), 'and deeper');
});

test('inclusion does not spread sideways to siblings', () => {
  const r = scope.compute(fixture({
    associationEdges: [[2, INCLUDE]],
    parentEdges: [[2, 1], [3, 1]],
  }));
  assert.ok(r.included.has(2), 'the associated node');
  assert.strictEqual(r.included.has(3), false, 'its unassociated sibling stays excluded');
});

test('rule 1 beats rule 4: exclusion inside an included region wins', () => {
  const r = scope.compute(fixture({
    associationEdges: [[1, INCLUDE], [2, EXCLUDE]],
    parentEdges: [[2, 1], [3, 2]],
  }));
  assert.ok(r.included.has(1));
  assert.strictEqual(r.included.has(2), false, 'associated with the exclusion target');
  assert.strictEqual(r.included.has(3), false, 'and its descendants');
});

test('rule 2 beats rule 3: explicit inclusion inside an excluded region survives', () => {
  // The load-bearing case carried over from ADR-0004: explicit beats inherited,
  // which is what makes both halves of Ethan's intent hold at once.
  const r = scope.compute(fixture({
    associationEdges: [[1, EXCLUDE], [2, INCLUDE]],
    parentEdges: [[2, 1]],
  }));
  assert.strictEqual(r.included.has(1), false, 'the excluded ancestor');
  assert.ok(r.included.has(2), 'the explicitly included node beneath it');
});

test('rule 3 beats rule 4: an excluded ancestor outranks an included one', () => {
  const r = scope.compute(fixture({
    associationEdges: [[1, INCLUDE], [2, EXCLUDE]],
    parentEdges: [[2, 1], [3, 2]],
  }));
  assert.strictEqual(r.included.has(3), false,
    'a node beneath both an included and an excluded ancestor is excluded');
});

// --- association is one relationship ---

test('a reference associates exactly as a tag does', () => {
  // The collapse, from the policy's side: nothing distinguishes how the
  // association arose, because storage has already folded them together.
  const r = scope.compute(fixture({ associationEdges: [[1, INCLUDE]] }));
  assert.ok(r.included.has(1));
});

test('mentioning an exclusion target excludes the mentioning node', () => {
  const r = scope.compute(fixture({
    associationEdges: [[1, INCLUDE], [2, INCLUDE], [2, EXCLUDE]],
  }));
  assert.ok(r.included.has(1));
  assert.strictEqual(r.included.has(2), false,
    'included by association, and excluded by another — exclusion wins');
});

test('extends: association with a specialisation counts as the general case', () => {
  const r = scope.compute(fixture({
    associationEdges: [[1, SPECIALISATION]],
    extendsEdges: [[SPECIALISATION, INCLUDE]],
  }));
  assert.ok(r.included.has(1));
});

test('extends widens exclusion the same way', () => {
  // Symmetry is the point of v0.2: exclusion has the same shape as inclusion.
  const r = scope.compute(fixture({
    associationEdges: [[1, 201]],
    extendsEdges: [[201, EXCLUDE]],
  }));
  assert.strictEqual(r.included.has(1), false);
});

// --- residency ---

test('page reaches residents the parent chain would need many steps for', () => {
  // 43,741 nodes on the live graph sit more than one parent step below their
  // page. `page` is not derivable from `parent`.
  const r = scope.compute(fixture({
    associationEdges: [[1, INCLUDE]],
    pageEdges: [[7, 1]],
  }));
  assert.ok(r.included.has(7), 'a resident of an included page');
});

test('exclusion reaches through residency too', () => {
  const r = scope.compute(fixture({
    associationEdges: [[1, INCLUDE], [2, EXCLUDE]],
    parentEdges: [[3, 1]],
    pageEdges: [[3, 2]],
  }));
  assert.strictEqual(r.included.has(3), false,
    'included by ancestry, excluded by the page it lives on');
});

// --- link nodes ---

test('a link node is excluded when its target is', () => {
  // A link node holds no content of its own. In scope by descent but pointing at
  // excluded content, it must not survive.
  const r = scope.compute(fixture({
    associationEdges: [[1, INCLUDE]],
    parentEdges: [[2, 1]],
    linkEdges: [[2, 500]],
  }));
  assert.ok(r.included.has(1));
  assert.strictEqual(r.included.has(2), false, 'its target is nowhere near the included set');
});

test('a link node survives when its target is included', () => {
  const r = scope.compute(fixture({
    associationEdges: [[1, INCLUDE]],
    parentEdges: [[2, 1], [3, 1]],
    linkEdges: [[2, 3]],
  }));
  assert.ok(r.included.has(2), 'target 3 is included, so the link node is too');
});

test('a link node cannot include itself by its own association', () => {
  const r = scope.compute(fixture({
    associationEdges: [[2, INCLUDE]],
    linkEdges: [[2, 500]],
  }));
  assert.strictEqual(r.included.has(2), false,
    'judged by its target, never by the associations it carries');
});

// --- structure ---

test('a parent cycle does not hang the closure', () => {
  const r = scope.compute(fixture({
    associationEdges: [[1, INCLUDE]],
    parentEdges: [[1, 2], [2, 1]],
  }));
  assert.ok(r.included.has(1));
});

// --- tag-role nodes ---
//
// Ethan's call, 2026-08-27: the agent should see the vocabulary it is scoped by,
// and he is not concerned about tag names themselves being sensitive. Without
// this an empty `list tag` reads as "this graph has no tags".

test('tag-role nodes are included as themselves', () => {
  const r = scope.compute(fixture({ tagRoleNodes: [TAG_ROLE] }));
  assert.ok(r.included.has(TAG_ROLE));
});

test('a tag-role node seeds nothing — its content follows the ordinary rules', () => {
  const r = scope.compute(fixture({
    tagRoleNodes: [TAG_ROLE],
    parentEdges: [[401, TAG_ROLE]],
  }));
  assert.ok(r.included.has(TAG_ROLE), 'the tag itself');
  assert.strictEqual(r.included.has(401), false,
    'a block written under it is ordinary content, and unassociated');
});

test('exclusion still outranks the tag role', () => {
  const r = scope.compute(fixture({
    tagRoleNodes: [TAG_ROLE, 402],
    associationEdges: [[TAG_ROLE, EXCLUDE]],
    parentEdges: [[402, 403]],
    pageEdges: [],
  }));
  assert.strictEqual(r.included.has(TAG_ROLE), false, 'associated with the exclusion target');
  assert.ok(r.included.has(402), 'an unrelated tag is unaffected');
});

// --- the workspace ---
//
// Verified end-to-end on a scratch graph before this test existed: with the
// workspace excluded, `upsert block --target-id <in workspace>` fails with
// `target-not-found`. The CLI reads the target to resolve it, that read is
// redacted to nothing, and the write gate is never reached. Read and write
// policy have to agree about the workspace or the write rule is unusable.

test('the workspace and its descendants are readable', () => {
  const r = scope.compute(fixture({
    workspaceNodes: [WORKSPACE],
    parentEdges: [[301, WORKSPACE], [302, 301]],
  }));
  assert.ok(r.included.has(WORKSPACE), 'the workspace itself');
  assert.ok(r.included.has(301), 'a block written under it');
  assert.ok(r.included.has(302), 'and deeper');
});

test('nodes associated with the workspace are readable too', () => {
  const r = scope.compute(fixture({
    workspaceNodes: [WORKSPACE],
    associationEdges: [[310, WORKSPACE]],
    parentEdges: [[311, 310]],
  }));
  assert.ok(r.included.has(310));
  assert.ok(r.included.has(311), 'its descendant');
});

test('the workspace is not a hole in the exclusion policy', () => {
  const r = scope.compute(fixture({
    workspaceNodes: [WORKSPACE],
    associationEdges: [[321, EXCLUDE]],
    parentEdges: [[321, WORKSPACE], [322, 321]],
  }));
  assert.ok(r.included.has(WORKSPACE));
  assert.strictEqual(r.included.has(321), false, 'excluded by association');
  assert.strictEqual(r.included.has(322), false, 'and its descendants');
});

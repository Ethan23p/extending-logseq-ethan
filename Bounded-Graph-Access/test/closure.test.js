'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { closure, descendants, ancestors } = require('../src/scope');

// A fixture graph small enough to reason about by hand, shaped like the case
// that motivated reference-admitted anchors: a project page carrying the
// include tag, and a journal day whose blocks point at it.
//
//   1  page "Project"            #creative, named        include seed
//   2  page "Journal 2026-09-06" named                   (ancestor only)
//   ├─ 3  "working on [[Project]] today"   refs 1        anchor by rule (3)
//   │  ├─ 4  "rushed writing of notes"                   descendant of anchor
//   │  ├─ 10 "see [[Secrets]]"             refs 7        refs an excluded NAME
//   │  ├─ 11 "cf. <diary line>"            refs 9        refs excluded content
//   │  │  └─ 13 "elaboration"                            descendant of tainted
//   │  └─ 12 "re: <block 11>"              refs 11       must NOT cascade
//   └─ 5  "unrelated errand"                             ancestor's other kid
//   6  "thoughts on <block 3>"             refs 3        refs a ref-admitted
//   7  page "Secrets"            #private, named         exclude seed
//   ├─ 8  "the secret"
//   └─ 16 "but also [[Project]]"           refs 1        admitted AND excluded
//   9  "<diary line>"            #private, unnamed       exclude seed
//   14 page "Claude's Workspace" named                   workspace seed
//   └─ 15 "a note the agent wrote"
const FIXTURE = {
  parentEdges: [
    [3, 2], [5, 2],
    [4, 3], [10, 3], [11, 3], [12, 3],
    [13, 11],
    [8, 7], [16, 7],
    [15, 14],
  ],
  refEdges: [
    [3, 1],
    [6, 3],
    [10, 7],
    [11, 9],
    [12, 11],
    [16, 1],
  ],
  includeSeeds: [1],
  excludeSeeds: [7, 9],
  workspaceSeeds: [14],
  named: [1, 2, 7, 14],
};

const run = (over = {}) => closure(Object.assign({}, FIXTURE, over));

test('a node refing an include-tagged node is an anchor, and its subtree comes with it', () => {
  const { allowed } = run();
  assert.ok(allowed.has(3), 'the journal block refing the project is admitted');
  assert.ok(allowed.has(4), "the anchor's child comes with it");
});

test('an anchor pulls its ancestors in as provenance', () => {
  const { allowed } = run();
  assert.ok(allowed.has(2), 'the journal day is in scope as the parent of an anchor');
});

test("an ancestor's other descendants are NOT admitted", () => {
  const { allowed } = run();
  assert.ok(!allowed.has(5), 'an ancestor is provenance, not an anchor');
});

test('rule (3) is one hop: a node refing a ref-admitted node is not admitted', () => {
  const { allowed } = run();
  assert.ok(allowed.has(3), 'precondition: 3 is admitted by reference');
  assert.ok(!allowed.has(6), 'a node admitted by reference does not admit its own referrers');
});

test('a ref-admitted node under an exclude tag stays excluded', () => {
  const { allowed, excluded } = run();
  assert.ok(!allowed.has(16), 'exclude is subtracted last, so it wins over rule (3)');
  assert.ok(excluded.has(16));
});

test('refing an excluded node that has a NAME keeps you in scope', () => {
  const { allowed } = run();
  assert.ok(allowed.has(10), 'a name is not content; naming the holes is deliberate');
});

test('refing an excluded node whose title is its content withholds you too', () => {
  const { allowed, excluded } = run();
  assert.ok(!allowed.has(11), 'the ref would render the excluded content inline');
  assert.ok(excluded.has(11), 'and it reads as [excluded], not as a vanished line');
});

test('the refs-to-excluded rule does not cascade to its own referrers', () => {
  const { allowed } = run();
  assert.ok(allowed.has(12), 'one hop, matching rule (3)');
});

test('a node withheld by the refs-to-excluded rule takes its descendants with it', () => {
  const { allowed } = run();
  assert.ok(!allowed.has(13));
});

test('the workspace subtree is in scope, and is the only thing writable', () => {
  const { allowed, workspace } = run();
  assert.ok(allowed.has(14) && allowed.has(15));
  assert.deepStrictEqual([...workspace].sort((a, b) => a - b), [14, 15]);
  for (const id of [1, 2, 3, 4, 10, 12]) {
    assert.ok(!workspace.has(id), `${id} is readable but must not be writable`);
  }
});

test('a node refing the workspace node is an anchor too', () => {
  // Rule (2) admits the workspace node, and rule (3) says refing a node
  // admitted by (1) or (2) is enough.
  const { allowed } = run({ refEdges: [...FIXTURE.refEdges, [20, 14]] });
  assert.ok(allowed.has(20));
});

test('nothing outside the closure leaks in', () => {
  const { allowed } = run();
  const expected = [1, 2, 3, 4, 10, 12, 14, 15];
  assert.deepStrictEqual([...allowed].sort((a, b) => a - b), expected);
});

// --- the primitives --------------------------------------------------------

test('descendants includes the seed and walks transitively', () => {
  const childrenOf = new Map([[1, [2, 3]], [3, [4]]]);
  const d = descendants(childrenOf, [1]);
  assert.deepStrictEqual([...d].sort((a, b) => a - b), [1, 2, 3, 4]);
});

test('ancestors walks up and excludes the seed itself', () => {
  const parentOf = new Map([[4, 3], [3, 2], [2, 1]]);
  assert.deepStrictEqual([...ancestors(parentOf, [4])].sort((a, b) => a - b), [1, 2, 3]);
});

test('ancestors terminates on a cycle rather than spinning', () => {
  const parentOf = new Map([[1, 2], [2, 3], [3, 1]]);
  assert.deepStrictEqual([...ancestors(parentOf, [1])].sort((a, b) => a - b), [1, 2, 3]);
});

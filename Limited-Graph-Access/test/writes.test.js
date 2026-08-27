'use strict';

// The write rule (ADR-0003). Synthetic ops throughout — no graph is written to.
//
// The op shapes here were captured from real CLI writes against a disposable
// scratch graph, not taken from documentation: `logseq upsert block` goes through
// `thread-api/apply-outliner-ops`, not `thread-api/transact` as the db-worker's
// own write-methods list would suggest.

const { test } = require('node:test');
const assert = require('node:assert');
const transit = require('transit-js');

const writes = require('../src/writes');

const IN_WORKSPACE = '30df186f-6698-40c6-8a7e-2a2cce1ed333';
const OUTSIDE = '6a8e2cbd-ae06-4c1a-b9c5-d600e368ad29';

const config = { workspaceTargets: ["Claude's Workspace"] };
const ctx = {
  config,
  workspace: { members: new Set([10, 11, 12]), missing: false },
  resolve: async (uuid) => {
    const s = writes.uuidString(uuid);
    if (s === IN_WORKSPACE) return 11;
    if (s === OUTSIDE) return 999;
    return null;
  },
};

const block = (title) => {
  const m = transit.map();
  m.set(transit.keyword('block/title'), title);
  return m;
};
const ops = (name, args) => ['repo', [[transit.keyword(name), args]], transit.map()];

test('an insert under the workspace root is allowed', async () => {
  const v = await writes.checkOutlinerOps(
    ops('insert-blocks', [[block('a note')], transit.uuid(IN_WORKSPACE), transit.map()]), ctx);
  assert.strictEqual(v.allowed, true, v.reason);
});

test('an insert anywhere else is refused, and says where writes belong', async () => {
  const v = await writes.checkOutlinerOps(
    ops('insert-blocks', [[block('a note')], transit.uuid(OUTSIDE), transit.map()]), ctx);
  assert.strictEqual(v.allowed, false);
  assert.match(v.reason, /Claude's Workspace/);
});

test('creating a page is refused', async () => {
  // A new page is by definition not under the workspace root at creation time,
  // and the op carries nothing that could say otherwise.
  const v = await writes.checkOutlinerOps(ops('create-page', ['Some Page', transit.map()]), ctx);
  assert.strictEqual(v.allowed, false);
  assert.match(v.reason, /creating a page/i);
});

test('an unrecognised operation is refused rather than guessed at', async () => {
  const v = await writes.checkOutlinerOps(ops('some-future-op', [[], transit.uuid(IN_WORKSPACE)]), ctx);
  assert.strictEqual(v.allowed, false);
  assert.match(v.reason, /not one the write gate knows how to check/);
});

test('an unresolvable target is refused', async () => {
  const v = await writes.checkOutlinerOps(
    ops('insert-blocks', [[block('x')], transit.uuid('11111111-2222-3333-4444-555555555555'), transit.map()]), ctx);
  assert.strictEqual(v.allowed, false);
  assert.match(v.reason, /could not be resolved/);
});

test('a malformed op list is refused rather than crashing', async () => {
  for (const bad of [null, 'nonsense', ['repo'], ['repo', 'not-an-array'], ['repo', [['x']]]]) {
    const v = await writes.checkOutlinerOps(bad, ctx);
    assert.strictEqual(v.allowed, false, `should refuse: ${JSON.stringify(bad)}`);
  }
});

test('a multi-op write is refused if any single op escapes the workspace', async () => {
  const mixed = ['repo', [
    [transit.keyword('insert-blocks'), [[block('fine')], transit.uuid(IN_WORKSPACE), transit.map()]],
    [transit.keyword('insert-blocks'), [[block('not fine')], transit.uuid(OUTSIDE), transit.map()]],
  ], transit.map()];
  const v = await writes.checkOutlinerOps(mixed, ctx);
  assert.strictEqual(v.allowed, false, 'one bad op must sink the whole call');
});

test('a move out of the workspace is refused', async () => {
  const v = await writes.checkOutlinerOps(
    ops('move-blocks', [[transit.uuid(IN_WORKSPACE)], transit.uuid(OUTSIDE), transit.map()]), ctx);
  assert.strictEqual(v.allowed, false);
});

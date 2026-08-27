'use strict';

// The write rule (ADR-0003). No graph is written to.
//
// Two halves. The second is driven from `fixtures/outliner-ops.json` — the raw
// transit bytes of one real CLI write per op, replayed through the gate exactly
// as they arrived on the wire. That matters more than it sounds: every defect
// this suite missed was a shape mismatch, and a synthetic op is an op whose shape
// the author already believed. `logseq upsert block` goes through
// `thread-api/apply-outliner-ops`, not `thread-api/transact` as the db-worker's
// own write-methods list would suggest.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const transit = require('transit-js');

const writes = require('../src/writes');
const upstream = require('../src/upstream');

const IN_WORKSPACE = '30df186f-6698-40c6-8a7e-2a2cce1ed333';
const OUTSIDE = '6a8e2cbd-ae06-4c1a-b9c5-d600e368ad29';

const config = { workspaceTargets: ["Claude's Workspace"] };

/**
 * Stand-in for the graph lookup, and deliberately strict about what it accepts.
 *
 * The real `resolveUuid` hands its argument to the db-worker verbatim as a query
 * input, where anything that is not a transit UUID matches nothing. A double that
 * merely stringifies its argument accepts values the graph would reject — which
 * is exactly how a single-element array passed as a uuid through the whole suite
 * and failed on the first real write. Every resolver here asserts the type first.
 */
const strict = (fn) => async (uuid) => {
  assert.ok(transit.isUUID(uuid),
    `the gate handed the graph a ${Array.isArray(uuid) ? 'array' : typeof uuid} where a uuid belongs`);
  return fn(writes.uuidString(uuid));
};

const ctx = {
  config,
  workspace: { members: new Set([10, 11, 12]), missing: false },
  resolve: strict((s) => {
    if (s === IN_WORKSPACE) return 11;
    if (s === OUTSIDE) return 999;
    return null;
  }),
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

test('the escape hatches inside apply-outliner-ops are refused by name', async () => {
  // `:transact` takes raw tx-data and `:batch-import-edn` takes a whole graph;
  // either one turns the single admitted write method into an unrestricted one.
  // Unrecognised-op fail-closed would already stop them, but "refused by accident"
  // is one op-table addition away from "not refused at all". CLAUDE.md fact 14.
  for (const name of ['transact', 'batch-import-edn']) {
    const v = await writes.checkOutlinerOps(ops(name, [[]]), ctx);
    assert.strictEqual(v.allowed, false);
    assert.match(v.reason, /is refused:/, `${name} must be refused by name, not by omission`);
  }
});

// --- replayed from real captured payloads ---

const FIXTURES = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'outliner-ops.json'), 'utf8'));

/** The `apply-outliner-ops` arguments of a captured op, decoded from the wire. */
const captured = (op) => {
  const f = FIXTURES.find((x) => x.op === op);
  assert.ok(f, `no fixture for ${op} — recapture with tools/capture-ops.js`);
  return upstream.reader.read(f.argsTransit);
};

/** A ctx that resolves every uuid it is handed to the same node. */
const resolvingAllTo = (id) => ({
  config,
  workspace: { members: new Set([11]), missing: false },
  resolve: strict(() => id),
});
const allInside = resolvingAllTo(11);
const allOutside = resolvingAllTo(999);

// Every op the gate admits, and the one it does not. Kept as a literal rather
// than derived from OP_TARGETS: a table that tests itself agrees with itself.
const ADMITTED = [
  ':insert-blocks', ':save-block', ':move-blocks', ':delete-blocks',
  ':batch-set-property', ':batch-remove-property', ':delete-page',
];

for (const op of ADMITTED) {
  test(`${op} is allowed when its targets are inside the workspace`, async () => {
    const v = await writes.checkOutlinerOps(captured(op), allInside);
    assert.strictEqual(v.allowed, true, v.reason);
  });

  test(`${op} is refused when its targets are outside`, async () => {
    const v = await writes.checkOutlinerOps(captured(op), allOutside);
    assert.strictEqual(v.allowed, false, `${op} escaped the workspace`);
    assert.match(v.reason, /Claude's Workspace/);
  });
}

test('the captured create-page is refused', async () => {
  const v = await writes.checkOutlinerOps(captured(':create-page'), allInside);
  assert.strictEqual(v.allowed, false, 'even with everything resolving inside');
});

test('move-blocks checks its sources, not only its destination', async () => {
  // RADAR §2a. The old table held one index per op and pointed at arg 1, so a
  // move whose destination was the workspace passed however far outside the
  // sources came from — an agent could lift any node in the graph into its own
  // workspace and then read it.
  const SOURCE = '63f042bb-af95-4f82-894f-b7258036d2a0';   // arg 0, from the fixture
  const DEST = '6a909fa7-4590-4a09-a4cf-cce00a175a2a';     // arg 1

  const v = await writes.checkOutlinerOps(captured(':move-blocks'), {
    config,
    workspace: { members: new Set([11]), missing: false },
    resolve: strict((s) => (s === DEST ? 11 : 999)),
  });
  assert.strictEqual(v.allowed, false, 'a source outside the workspace must sink the move');

  // And the mirror: dragging workspace content out is refused too.
  const out = await writes.checkOutlinerOps(captured(':move-blocks'), {
    config,
    workspace: { members: new Set([11]), missing: false },
    resolve: strict((s) => (s === SOURCE ? 11 : 999)),
  });
  assert.strictEqual(out.allowed, false);
});

test('save-block carries its uuid inside a map, and the gate finds it', async () => {
  // RADAR §2b. `collectUuids` only understood scalars and arrays, so every
  // save-block looked target-less and was refused — the agent could create a
  // block in its own workspace and then never revise it.
  const args = captured(':save-block');
  const [, ops_] = args;
  const found = writes.collectUuids(ops_[0][1][0]).map(writes.uuidString);
  assert.deepStrictEqual(found, ['f7c01441-fede-4927-8b22-406a5e4df5fc']);
});

test('a block map contributes only its own uuid, not its neighbours', async () => {
  // Deliberately no recursion into map values: a save-block argument also names
  // :block/page and :block/parent, and checking those would gate the write on
  // nodes it is not writing to.
  const m = transit.map();
  m.set(transit.keyword('block/uuid'), transit.uuid(IN_WORKSPACE));
  const page = transit.map();
  page.set(transit.keyword('block/uuid'), transit.uuid(OUTSIDE));
  m.set(transit.keyword('block/page'), page);

  assert.deepStrictEqual(writes.collectUuids(m).map(writes.uuidString), [IN_WORKSPACE]);
});

test('a one-element list yields the uuid inside it, not the list', () => {
  // The defect the strict resolver above exists to catch. `[uuid].toString()` is
  // a valid uuid string — Array.prototype.toString joins its elements — so the
  // old `toString()` sniff accepted the list itself and handed *that* to the
  // graph, where it matched nothing. Every list-shaped op (delete-blocks, both
  // batch-property ops, move-blocks' sources) was refused live while passing here.
  const one = [transit.uuid(IN_WORKSPACE)];
  assert.strictEqual(writes.uuidString(one), null, 'a list is not a uuid');

  const found = writes.collectUuids(one);
  assert.strictEqual(found.length, 1);
  assert.ok(transit.isUUID(found[0]), 'and what comes out is what the graph can match');
});

test('a map with no uuid is a target the gate cannot identify', async () => {
  const v = await writes.checkOutlinerOps(
    ops('save-block', [block('a revision of nothing in particular'), transit.map()]), ctx);
  assert.strictEqual(v.allowed, false);
  assert.match(v.reason, /no target/);
});

'use strict';

// Unit tests for the redactor. Synthetic transit values throughout — no graph.
//
// Most of these assert *over*-redaction, which is the point: under ADR-0008 a
// column that cannot be proven safe drops its row. Asserting the conservative
// outcome is cheap to state and hard to get subtly wrong, which is the opposite
// of the analysis this replaced.

const { test } = require('node:test');
const assert = require('node:assert');
const transit = require('transit-js');

const redact = require('../src/redact');
const edn = require('../src/edn');

const included = new Set([1, 2, 3]);

const kw = transit.keyword;
const node = (id, title) => {
  const m = transit.map();
  m.set(kw('db/id'), id);
  if (title !== undefined) m.set(kw('block/title'), title);
  return m;
};
const items = (result) => {
  if (transit.isSet(result)) { const out = []; result.forEach((r) => out.push(r)); return out; }
  if (transit.isList(result)) return result.rep;
  return result;
};

// --- reading the find spec ---

test('a variable in entity position is an entity column', () => {
  const q = edn.read('[:find ?b ?t :where [?b :block/title ?t]]');
  const shape = redact.shapeOf(q);
  assert.strictEqual(shape.kind, 'tuples');
  assert.deepStrictEqual(redact.verdictsFor(shape), [redact.ENTITY, redact.DERIVED],
    '?b is an entity; ?t derives from it and ?b is checked in the same row');
});

test('a variable introduced only by a rule invocation still counts', () => {
  const q = edn.read('[:find ?b :in $ % :where (tags ?b ["creative"])]');
  const shape = redact.shapeOf(q);
  assert.strictEqual(redact.verdictsFor(shape)[0], redact.ENTITY);
});

test('aggregates are their own kind, not entity columns', () => {
  const q = edn.read('[:find (count ?b) :where [?b :block/uuid]]');
  const shape = redact.shapeOf(q);
  assert.strictEqual(redact.verdictsFor(shape)[0], redact.AGGREGATE);
});

test('a collection find spec is recognised rather than bypassed', () => {
  // The shape every CLI search sends. v0.1 did not model it, so its rows were
  // never examined as rows at all.
  const q = edn.read('[:find [(pull ?e [:db/id :block/title]) ...] :where [?e :block/title ?t]]');
  const shape = redact.shapeOf(q);
  assert.strictEqual(shape.kind, 'collection');
  assert.strictEqual(redact.verdictsFor(shape)[0], redact.PULL);
});

// --- fail closed ---

test('a value column drops its row, even though the row names no id', () => {
  // Hole 1a: `[:find ?title …]` returned the titles of excluded nodes, because
  // the row held no id to check. Now the unprovable column takes the row with it.
  const q = edn.read('[:find ?title :where [?b :block/title ?title]]');
  const result = transit.set([['Mental Health Diary'], ['anything at all']]);
  const { result: out, omissions } = redact.redactQueryResult(result, q, included);
  assert.strictEqual(items(out).length, 0, 'nothing survives a column we cannot vouch for');
  assert.strictEqual(omissions.rows, 2, 'and the omission is counted, not silent');
});

test('an unparseable query yields nothing', () => {
  const result = transit.set([[1, 'kept?'], [99, 'no']]);
  const { result: out, omissions } = redact.redactQueryResult(result, null, included);
  assert.strictEqual(items(out).length, 0);
  assert.strictEqual(omissions.rows, 2);
});

test('a row wider than its find spec is refused', () => {
  const q = edn.read('[:find ?b :where [?b :block/title ?t]]');
  const result = transit.set([[1, 'an extra column nobody asked for']]);
  const { result: out } = redact.redactQueryResult(result, q, included);
  assert.strictEqual(items(out).length, 0);
});

test('a ref-valued column is checked, not assumed to be a value', () => {
  // Hole 1c: `[:find ?p :where [?b :block/parent ?p]]` projects entity ids in
  // what looks like value position. ?p is in entity position of no pattern here,
  // so it is unproven — and dropped.
  const q = edn.read('[:find ?p :where [?b :block/parent ?p]]');
  const result = transit.set([[3], [99]]);
  const { result: out } = redact.redactQueryResult(result, q, included);
  assert.strictEqual(items(out).length, 0, 'neither survives; over-redaction, not a leak');
});

// --- entity and aggregate columns ---

test('rows holding an excluded id are dropped and included ones kept', () => {
  const q = edn.read('[:find ?b :where [?b :block/title ?t]]');
  const result = transit.set([[1], [99], [2]]);
  const { result: out, omissions } = redact.redactQueryResult(result, q, included);
  assert.strictEqual(items(out).length, 2);
  assert.strictEqual(omissions.rows, 1);
});

test('a title rides along with its node, and falls with it', () => {
  // The everyday query, and the reason this analyser tracks provenance rather
  // than refusing every value column: `?t` is safe precisely because `?b` is in
  // the row and checked, so the pair survives or goes together.
  const q = edn.read('[:find ?b ?t :where [?b :block/title ?t]]');
  const result = transit.set([[1, 'kept'], [99, 'excluded'], [2, 'kept too']]);
  const { result: out, omissions } = redact.redactQueryResult(result, q, included);

  const rows = items(out);
  assert.strictEqual(rows.length, 2);
  assert.ok(!JSON.stringify(rows).includes('excluded'), 'the excluded title is gone');
  assert.strictEqual(omissions.rows, 1);
});

test('a value derived through a function keeps its provenance', () => {
  // `[(lower-case ?t) ?lower]` — the shape every CLI search uses internally.
  const q = edn.read('[:find ?b ?lower :in $ ?query :where [?b :block/title ?t] [(lower-case ?t) ?lower]]');
  const shape = redact.shapeOf(q);
  assert.deepStrictEqual(redact.verdictsFor(shape), [redact.ENTITY, redact.DERIVED]);
});

test('a query input is nobody content, so it does not poison a row', () => {
  const q = edn.read('[:find ?b ?query :in $ ?query :where [?b :block/title ?t]]');
  const shape = redact.shapeOf(q);
  assert.deepStrictEqual(redact.verdictsFor(shape), [redact.ENTITY, redact.DERIVED]);
});

test('an aggregate survives even when its value matches an excluded id', () => {
  // Why column analysis exists at all: 99 is not included, but here it is a count.
  const q = edn.read('[:find (count ?b) :where [?b :block/uuid]]');
  const result = transit.list([[99]]);
  const { result: out, omissions } = redact.redactQueryResult(result, q, included);
  assert.deepStrictEqual(out.rep, [[99]]);
  assert.strictEqual(omissions.rows, 0);
});

test('an aggregate that returns content rather than a number is refused', () => {
  const q = edn.read('[:find (max ?title) :where [?b :block/title ?title]]');
  const result = transit.list([['the latest title']]);
  const { result: out } = redact.redactQueryResult(result, q, included);
  assert.strictEqual(items(out).length, 0);
});

// --- pull maps ---

test('a collection of pulls drops the excluded ones and serialises', () => {
  // The bug this replaces: the DROP sentinel was pushed into the result and the
  // transit writer threw "Cannot write Symbol", failing the whole call with a
  // 500. Every CLI search touching one excluded node hit it.
  const q = edn.read('[:find [(pull ?e [:db/id :block/title]) ...] :where [?e :block/title ?t]]');
  const result = transit.list([node(1, 'kept'), node(99, 'excluded'), node(2, 'kept')]);
  const { result: out, omissions } = redact.redactQueryResult(result, q, included);

  assert.strictEqual(out.rep.length, 2);
  assert.strictEqual(omissions.rows, 1);
  assert.doesNotThrow(() => transit.writer('json').write(out),
    'the result must survive serialisation');
});

test('pull maps whose :db/id is excluded are dropped wherever they appear', () => {
  const q = edn.read('[:find (pull ?p [:db/id {:block/_page [:db/id :block/title]}]) :where [?p :block/name ?n]]');
  const page = transit.map();
  page.set(kw('db/id'), 1);
  page.set(kw('block/_page'), [node(2, 'included'), node(77, 'excluded'), node(3, 'included')]);
  const result = transit.list([[page]]);

  const { result: out, omissions } = redact.redactQueryResult(result, q, included);
  const residents = out.rep[0][0].get(kw('block/_page'));

  assert.strictEqual(residents.length, 2, 'the reverse-pulled resident is gone');
  assert.strictEqual(omissions.nodes, 1);
});

test('a node-shaped map with no :db/id is dropped', () => {
  // Hole 4: the backstop only backstopped pulls that happened to select the one
  // attribute that makes checking possible.
  const m = transit.map();
  m.set(kw('block/title'), 'no id, so no way to check this');
  const { result: out, omissions } = redact.redactGeneric(transit.list([m]), included);
  assert.strictEqual(out.rep.length, 0);
  assert.strictEqual(omissions.nodes, 1);
});

test('a map that is not node-shaped passes through', () => {
  // Server metadata and option maps must not be mistaken for content.
  const m = transit.map();
  m.set(kw('sibling?'), false);
  const { result: out } = redact.redactGeneric(transit.list([m]), included);
  assert.strictEqual(out.rep.length, 1);
});

test('nested maps are redacted at any depth', () => {
  const inner = node(55, 'deep and excluded');
  const mid = transit.map();
  mid.set(kw('db/id'), 2);
  mid.set(kw('block/children'), [inner, node(3)]);

  const { result: out, omissions } = redact.redactGeneric(transit.list([[mid]]), included);
  const kids = out.rep[0][0].get(kw('block/children'));
  assert.strictEqual(kids.length, 1);
  assert.strictEqual(omissions.nodes, 1);
});

test('keyword namespaces are compared in full', () => {
  // `.name()` on :db/id returns 'id'. Comparing that alone silently matches
  // nothing, and the redactor passes everything through.
  const m = transit.map();
  m.set(kw('db/id'), 404);
  const { omissions } = redact.redactGeneric(transit.list([[m]]), included);
  assert.strictEqual(omissions.nodes, 1, 'the excluded node must actually be detected');
});

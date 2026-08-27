'use strict';

// Unit tests for the redactor. Synthetic transit values throughout — no graph.

const { test } = require('node:test');
const assert = require('node:assert');
const transit = require('transit-js');

const redact = require('../src/redact');
const edn = require('../src/edn');

const scope = new Set([1, 2, 3]);

const kw = transit.keyword;
const node = (id, title) => {
  const m = transit.map();
  m.set(kw('db/id'), id);
  if (title !== undefined) m.set(kw('block/title'), title);
  return m;
};

test('analyseFind marks entity columns from data patterns', () => {
  const q = edn.read('[:find ?b ?t :where [?b :block/title ?t]]');
  const { columns, parsed } = redact.analyseFind(q);
  assert.strictEqual(parsed, true);
  assert.deepStrictEqual(columns, [true, false],
    '?b is in entity position; ?t is a value');
});

test('analyseFind marks entity vars introduced only by a rule invocation', () => {
  const q = edn.read('[:find ?b :in $ % :where (tags ?b ["Projects"])]');
  const { columns } = redact.analyseFind(q);
  assert.deepStrictEqual(columns, [true]);
});

test('analyseFind does not treat aggregates as id columns', () => {
  const q = edn.read('[:find (count ?b) :where [?b :block/uuid]]');
  const { columns } = redact.analyseFind(q);
  assert.deepStrictEqual(columns, [false],
    'a count that happens to equal a withheld node id must not be dropped');
});

test('analyseFind ignores predicate arguments', () => {
  const q = edn.read('[:find ?t :where [?b :block/title ?t] [(clojure.string/includes? ?t "x")]]');
  const { columns, entityVars } = redact.analyseFind(q);
  assert.deepStrictEqual(columns, [false], '?t is a value, not an entity');
  assert.ok(entityVars.has('?b'));
});

test('rows holding a withheld id are dropped', () => {
  const q = edn.read('[:find ?b ?t :where [?b :block/title ?t]]');
  const result = transit.set([[1, 'kept'], [99, 'withheld'], [2, 'kept too']]);
  const { result: out, stats } = redact.redactQueryResult(result, q, scope);

  const kept = [];
  out.forEach((r) => kept.push(r));
  assert.strictEqual(kept.length, 2);
  assert.strictEqual(stats.rows, 1);
});

test('an aggregate row survives even when its value matches a withheld id', () => {
  // The reason column analysis exists: 99 is not in scope, but here it is a count.
  const q = edn.read('[:find (count ?b) :where [?b :block/uuid]]');
  const result = transit.list([[99]]);
  const { result: out, stats } = redact.redactQueryResult(result, q, scope);
  assert.deepStrictEqual(out.rep, [[99]]);
  assert.strictEqual(stats.rows, 0);
});

test('without a parseable query every integer column is treated as an id', () => {
  // Over-redacting is the safe direction, and it is reported rather than silent.
  const result = transit.set([[1, 'kept'], [99, 'withheld']]);
  const { result: out, stats } = redact.redactQueryResult(result, null, scope);
  const kept = [];
  out.forEach((r) => kept.push(r));
  assert.strictEqual(kept.length, 1);
  assert.strictEqual(stats.rows, 1);
});

test('pull maps whose :db/id is withheld are dropped wherever they appear', () => {
  const q = edn.read('[:find (pull ?p [:db/id {:block/_page [:db/id :block/title]}]) :where [?p :block/name ?n]]');
  const page = transit.map();
  page.set(transit.keyword('db/id'), 1);
  page.set(transit.keyword('block/_page'), [node(2, 'in scope'), node(77, 'withheld'), node(3, 'in scope')]);
  const result = transit.list([[page]]);

  const { result: out, stats } = redact.redactQueryResult(result, q, scope);
  const children = out.rep[0][0].get(transit.keyword('block/_page'));

  assert.strictEqual(children.length, 2, 'the reverse-pulled sibling is gone');
  assert.strictEqual(stats.nodes, 1);
});

test('a row whose every cell was withheld is dropped, not returned empty', () => {
  const q = edn.read('[:find (pull ?p [:db/id]) :where [?p :block/name ?n]]');
  const result = transit.list([[node(88)], [node(1)]]);
  const { result: out, stats } = redact.redactQueryResult(result, q, scope);

  assert.strictEqual(out.rep.length, 1, 'the fully-withheld row is removed');
  assert.strictEqual(stats.rows, 1, 'and counted as a withheld row');
});

test('nested maps are redacted at any depth', () => {
  const inner = node(55, 'deep and withheld');
  const mid = transit.map();
  mid.set(transit.keyword('db/id'), 2);
  mid.set(transit.keyword('block/children'), [inner, node(3)]);

  const { result: out, stats } = redact.redactGeneric(transit.list([[mid]]), scope);
  const kids = out.rep[0][0].get(transit.keyword('block/children'));
  assert.strictEqual(kids.length, 1);
  assert.strictEqual(stats.nodes, 1);
});

test('keyword namespaces are compared in full', () => {
  // `.name()` on :db/id returns 'id'. Comparing that alone silently matches
  // nothing, and the redactor passes everything through.
  const m = transit.map();
  m.set(transit.keyword('db/id'), 404);
  const { stats } = redact.redactGeneric(transit.list([[m]]), scope);
  assert.strictEqual(stats.nodes, 1, 'the withheld node must actually be detected');
});

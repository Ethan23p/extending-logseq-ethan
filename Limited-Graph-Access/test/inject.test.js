'use strict';

// Pattern-1 clause injection. Synthetic queries throughout — no graph.
//
// The assertions are mostly about *structure*: what the rewritten query form is,
// and that the inputs line up with the bindings. A binding in the wrong place or
// an input out of order does not fail loudly — Datalog just answers a different
// question — so the shape is what has to be pinned down.

const { test } = require('node:test');
const assert = require('node:assert');
const transit = require('transit-js');

const inject = require('../src/inject');
const redact = require('../src/redact');
const edn = require('../src/edn');
const tv = require('../src/tv');

const included = new Set([1, 2, 3]);

/** The rewritten query as plain JS, which is far easier to assert against. */
const shape = (queryForm) => tv.plain(queryForm);

test('a query with no :in gets one, carrying $ before the binding', () => {
  // Omitting `:in` means an implicit `[$]`, so the database has to be named
  // again the moment anything else is bound. Forgetting this shifts every
  // input by one and the query silently answers nonsense.
  const r = inject.constrain(edn.read('[:find ?b :where [?b :block/title ?t]]'), included);

  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(shape(r.queryForm),
    [':find', '?b', ':in', '$', ['?b', '...'], ':where', ['?b', ':block/title', '?t']]);
  assert.deepStrictEqual(r.extraInputs, [[1, 2, 3]]);
  assert.deepStrictEqual([...r.constrained], ['?b']);
});

test('an existing :in keeps its contents and its order', () => {
  // `%` is the rules input and is positional; a binding inserted before it would
  // hand the rules to the wrong variable.
  const q = edn.read('[:find ?b :in $ % ?query :where (tags ?b ["creative"]) [?b :block/title ?query]]');
  const r = inject.constrain(q, included);

  assert.strictEqual(r.ok, true);
  const s = shape(r.queryForm);
  assert.deepStrictEqual(s.slice(0, 6), [':find', '?b', ':in', '$', '%', '?query']);
  assert.deepStrictEqual(s[6], ['?b', '...'], 'the binding goes last in :in');
  assert.strictEqual(s[7], ':where');
});

test('a variable the caller already binds through :in is left alone', () => {
  // Re-binding an input would override the value the caller passed.
  const q = edn.read('[:find ?b :in $ ?t :where [?b :block/title ?t]]');
  const r = inject.constrain(q, included);

  assert.deepStrictEqual([...r.constrained], ['?b'], '?t is the caller\'s, ?b is ours');
  assert.strictEqual(r.extraInputs.length, 1);
});

test('every entity variable is constrained, and inputs match one for one', () => {
  const q = edn.read('[:find ?a ?b :where [?a :block/parent ?b] [?b :block/title ?t]]');
  const r = inject.constrain(q, included);

  assert.deepStrictEqual([...r.constrained].sort(), ['?a', '?b']);
  assert.strictEqual(r.extraInputs.length, 2, 'one input per binding, or they misalign');
  for (const input of r.extraInputs) assert.deepStrictEqual(input, [1, 2, 3]);
});

test('a query the injector cannot read is forwarded untouched', () => {
  // Not a refusal: injection only ever narrows, so failing to inject costs
  // completeness and nothing else. The redactor still judges the result.
  for (const bad of [null, 'nonsense', edn.read('[:find ?b]')]) {
    const r = inject.constrain(bad, included);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.constrained.size, 0);
    assert.strictEqual(r.queryForm, bad, 'and it comes back exactly as it arrived');
  }
});

test('a query with nothing to constrain is left alone', () => {
  const r = inject.constrain(edn.read('[:find ?x :in $ ?x :where [(identity ?x) ?y]]'), included);
  assert.strictEqual(r.ok, false);
});

test('the aggregate case: the count is over constrained entities', () => {
  // The reason injection is on the correctness path rather than the performance
  // one. There is no row to drop here, so post-filtering can never fix it.
  const r = inject.constrain(edn.read('[:find (count ?b) :where [?b :block/title ?t]]'), included);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(shape(r.queryForm),
    [':find', ['count', '?b'], ':in', '$', ['?b', '...'], ':where', ['?b', ':block/title', '?t']]);
});

// --- what injection buys the redactor ---

test('a value column becomes readable once its entity is constrained', () => {
  // `[:find ?title …]` fails closed on its own: the row holds no id to check.
  // With ?b constrained the query could only have matched included nodes, so the
  // titles are theirs. This is the browsing case that post-filtering alone kills.
  const q = edn.read('[:find ?t :where [?b :block/title ?t]]');
  const s = redact.shapeOf(q);

  assert.strictEqual(redact.verdictsFor(s)[0], redact.UNPROVEN, 'without injection');
  assert.strictEqual(redact.verdictsFor(s, new Set(['?b']))[0], redact.SCOPED, 'with it');

  const result = transit.set([['a title'], ['another']]);
  const { result: out } = redact.redactQueryResult(result, q, included, new Set(['?b']));
  assert.strictEqual(out.size !== undefined ? out.size : out.length, 2);
});

test('a constrained column still checks numbers, which might be somebody else\'s id', () => {
  // `[?b :block/parent ?p]` derives ?p from a constrained ?b, but ?p is a
  // *reference*: an included node may well have an excluded parent. Constraining
  // the owner says nothing about the value, so numbers are checked on their own.
  const q = edn.read('[:find ?p :where [?b :block/parent ?p]]');
  const constrained = new Set(['?b']);
  assert.strictEqual(redact.verdictsFor(redact.shapeOf(q), constrained)[0], redact.SCOPED);

  const { result: out, omissions } = redact.redactQueryResult(
    transit.set([[2], [77]]), q, included, constrained);
  const rows = [];
  out.forEach((r) => rows.push(r));
  assert.deepStrictEqual(rows, [[2]], 'the excluded parent id does not ride out on a constraint');
  assert.strictEqual(omissions.rows, 1);
});

test('injection never loosens a column whose provenance is unknown', () => {
  const q = edn.read('[:find ?mystery :where [?b :block/title ?t]]');
  const verdicts = redact.verdictsFor(redact.shapeOf(q), new Set(['?b']));
  assert.strictEqual(verdicts[0], redact.UNPROVEN);
});

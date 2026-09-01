'use strict';

const test = require('node:test');
const assert = require('node:assert');

const redact = require('../src/redact');
const writes = require('../src/writes');
const { descendants } = require('../src/scope');

const scope = {
  allowed: new Set([100, 101, 102]),
  workspace: new Set([200, 201]),
  pageTitles: { 300: 'A Page Title' },
};

// --- reads -----------------------------------------------------------------

test('an allowed line survives verbatim, glyphs and all', () => {
  const out = redact.human('101 ├── real content here', scope);
  assert.strictEqual(out, '101 ├── real content here');
});

test('a disallowed line keeps its id, indentation and glyphs', () => {
  const out = redact.human('999 │   ├── secret content', scope);
  assert.strictEqual(out, '999 │   ├── [redacted]');
});

test('an excluded page is named; an excluded block is not', () => {
  assert.strictEqual(redact.human('300 ├── x', scope), '300 ├── [redacted: A Page Title]');
  assert.strictEqual(redact.human('999 ├── x', scope), '999 ├── [redacted]');
});

test('a continuation line inherits the disposition of the line above it', () => {
  const allowed = redact.human('101 ├── first line\n      second line', scope);
  assert.match(allowed, /second line/);

  const denied = redact.human('999 ├── first line\n      second line', scope);
  assert.doesNotMatch(denied, /second line/);
});

test('an unrecognised line fails CLOSED', () => {
  // The exact shape that leaked in the earlier research: content with the id
  // somewhere other than the prefix. It must not survive.
  const out = redact.human('Secret Thing (id moved to end) 999', scope);
  assert.doesNotMatch(out, /Secret Thing/);
});

test('a leading line with no id and nothing before it is redacted', () => {
  const out = redact.human('orphan content with no id', scope);
  assert.doesNotMatch(out, /orphan content/);
});

test('structural lines pass and Count is recomputed post-filter', () => {
  const input = ['id     title', '101  keep', '999  drop', 'Count: 2'].join('\n');
  const out = redact.human(input, scope);
  assert.match(out, /^id {5}title$/m);
  assert.match(out, /Count: 1$/m);
});

test('a thousands-separated Count is recognised, not redacted', () => {
  const out = redact.human(['101  keep', 'Count: 1,044'].join('\n'), scope);
  assert.match(out, /^Count: 1$/m);
  assert.doesNotMatch(out, /Count.*redacted/);
});

test('a recomputed Count is itself thousands-separated', () => {
  const rows = Array.from({ length: 1500 }, () => '101  keep');
  const out = redact.human([...rows, 'Count: 9,999'].join('\n'), scope);
  assert.match(out, /^Count: 1,500$/m);
});

test('continuations of a redacted line are dropped, not re-marked', () => {
  const out = redact.human('999 ├── first\n      second\n      third', scope);
  assert.strictEqual((out.match(/redacted/g) || []).length, 1);
});

test('a run of flat redacted rows collapses to one line', () => {
  const input = ['901  a', '902  b', '903  c', '904  d'].join('\n');
  const out = redact.human(input, scope);
  assert.match(out, /… 4 redacted …/);
  assert.doesNotMatch(out, /901/);
});

test('a short run keeps its ids', () => {
  const out = redact.human(['901  a', '902  b'].join('\n'), scope);
  assert.match(out, /901/);
  assert.doesNotMatch(out, /…/);
});

test('tree lines never collapse — indentation is the information', () => {
  const input = ['999 ├── a', '998 ├── b', '997 └── c'].join('\n');
  const out = redact.human(input, scope);
  assert.doesNotMatch(out, /…/);
  assert.strictEqual((out.match(/redacted/g) || []).length, 3);
});

test('json filtering redacts by db/id at any depth', () => {
  const input = JSON.stringify({
    status: 'ok',
    data: { root: { 'db/id': 101, 'block/title': 'keep', kids: [{ 'db/id': 999, 'block/title': 'drop' }] } },
  });
  const res = redact.json(input, scope);
  assert.ok(res.ok);
  assert.match(res.text, /keep/);
  assert.doesNotMatch(res.text, /drop/);
  assert.match(res.text, /"redacted":true/);
});

test('unparseable json is refused, not passed through', () => {
  assert.strictEqual(redact.json('not json at all', scope).ok, false);
});

test('aggregates are recognised, projections are not', () => {
  assert.ok(redact.isAggregate('1968\n'));
  assert.ok(redact.isAggregate('[[1 2] [3 4]]\n'));
  assert.ok(!redact.isAggregate('[182 "Claude\'s Workspace"]\n'));
});

// --- writes ----------------------------------------------------------------

const cfg = {};

test('a content write inside the workspace is allowed', () => {
  assert.strictEqual(writes.check(cfg, scope, 'upsert block', ['--target-id', '200']).allow, true);
});

test('a content write outside the workspace is refused', () => {
  const v = writes.check(cfg, scope, 'upsert block', ['--target-id', '999']);
  assert.strictEqual(v.allow, false);
  assert.match(v.reason, /outside the workspace/);
});

test('a vector of ids is refused if any one is outside', () => {
  const v = writes.check(cfg, scope, 'remove block', ['--id', '[200,999]']);
  assert.strictEqual(v.allow, false);
});

test('vocabulary writes are refused outright', () => {
  for (const c of ['upsert tag', 'upsert property', 'remove tag', 'remove property']) {
    assert.strictEqual(writes.check(cfg, scope, c, ['--target-id', '200']).allow, false, c);
  }
});

test('graph-level commands are refused outright', () => {
  for (const c of ['graph create', 'graph remove', 'graph import', 'graph backup remove']) {
    assert.strictEqual(writes.check(cfg, scope, c, []).allow, false, c);
  }
});

test('a write naming no target is refused', () => {
  const v = writes.check(cfg, scope, 'upsert page', ['--title', 'New Free-standing Page']);
  assert.strictEqual(v.allow, false);
  assert.match(v.reason, /names no target/);
});

test('an unrecognised write command is refused rather than guessed at', () => {
  assert.strictEqual(writes.check(cfg, scope, 'upsert something-new', ['--target-id', '200']).allow, false);
});

// --- closure ---------------------------------------------------------------

test('descendants includes the seed and walks transitively', () => {
  const childrenOf = new Map([[1, [2, 3]], [3, [4]]]);
  const d = descendants(childrenOf, [1]);
  assert.deepStrictEqual([...d].sort((a, b) => a - b), [1, 2, 3, 4]);
});

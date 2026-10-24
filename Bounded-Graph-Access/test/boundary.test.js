'use strict';

const test = require('node:test');
const assert = require('node:assert');

const reads = require('../src/reads');
const writes = require('../src/writes');
const { descendants, widen } = require('../src/scope');

const scope = {
  allowed: new Set([100, 101, 102]),
  // 300 and 800 sit under an excludeTag — a deliberate decision.
  // 400, 900-999 were simply never pulled into scope — no decision at all.
  excluded: new Set([300, 800]),
  workspace: new Set([200, 201]),
  pageTitles: { 300: 'A Page Title', 400: 'Another Page' },
};

// --- reads -----------------------------------------------------------------

test('an allowed line survives verbatim, glyphs and all', () => {
  const out = reads.human('101 ├── real content here', scope);
  assert.strictEqual(out, '101 ├── real content here');
});

test('a line with no scope decision behind it is marked not included', () => {
  const out = reads.human('999 │   ├── secret content', scope);
  assert.strictEqual(out, '999 │   ├── [not included]');
});

test('an excluded page is named; an excluded block is not', () => {
  assert.strictEqual(reads.human('300 ├── x', scope), '300 ├── [excluded: A Page Title]');
  assert.strictEqual(reads.human('800 ├── x', scope), '800 ├── [excluded]');
});

test('a not-included page is named too — naming is about pages, not decisions', () => {
  assert.strictEqual(reads.human('400 ├── x', scope), '400 ├── [not included: Another Page]');
});

test('a continuation line inherits the disposition of the line above it', () => {
  const allowed = reads.human('101 ├── first line\n      second line', scope);
  assert.match(allowed, /second line/);

  const withheld = reads.human('999 ├── first line\n      second line', scope);
  assert.doesNotMatch(withheld, /second line/);
});

test('an unrecognised line fails CLOSED', () => {
  // The exact shape that leaked in the earlier research: content with the id
  // somewhere other than the prefix. It must not survive.
  const out = reads.human('Secret Thing (id moved to end) 999', scope);
  assert.doesNotMatch(out, /Secret Thing/);
});

test('a leading line with no id and nothing before it is withheld', () => {
  const out = reads.human('orphan content with no id', scope);
  assert.doesNotMatch(out, /orphan content/);
});

test('structural lines pass and Count is recomputed post-filter', () => {
  const input = ['id     title', '101  keep', '999  drop', 'Count: 2'].join('\n');
  const out = reads.human(input, scope);
  assert.match(out, /^id {5}title$/m);
  assert.match(out, /Count: 1$/m);
});

test('a thousands-separated Count is recognised, not withheld', () => {
  const out = reads.human(['101  keep', 'Count: 1,044'].join('\n'), scope);
  assert.match(out, /^Count: 1$/m);
  assert.doesNotMatch(out, /Count.*not included/);
});

test('a recomputed Count is itself thousands-separated', () => {
  const rows = Array.from({ length: 1500 }, () => '101  keep');
  const out = reads.human([...rows, 'Count: 9,999'].join('\n'), scope);
  assert.match(out, /^Count: 1,500$/m);
});

test('continuations of a withheld line are dropped, not re-marked', () => {
  const out = reads.human('999 ├── first\n      second\n      third', scope);
  assert.strictEqual((out.match(/not included/g) || []).length, 1);
});

test('withheld rows in a flat result set become one tally, wherever they fall', () => {
  // Sorted results interleave, so runs are short; a tally does not care.
  const input = ['id     title', '901  a', '101  keep', '800  b', '902  c', 'Count: 4'].join('\n');
  const out = reads.human(input, scope, { flat: true });
  assert.doesNotMatch(out, /901|902|800/);
  assert.match(out, /^… 2 not included, 1 excluded …$/m);
  assert.match(out, /101  keep/);
  assert.match(out, /^Count: 1$/m);
});

test('a single-category tally names only that category', () => {
  const out = reads.human(['901  a', '902  b'].join('\n'), scope, { flat: true });
  assert.strictEqual(out, '… 2 not included …');
});

test('outside a flat result set, a root of show keeps its own marker', () => {
  // What was asked for: "Ethan pointed me at that block, and it is withheld".
  assert.strictEqual(reads.human('901 a', scope), '901 [not included]');
});

test('a withheld subtree is one marker, its withheld descendants counted', () => {
  const input = ['101 root', '999 ├── a', '998 │   ├── b', '997 │   └── c', '102 └── d'].join('\n');
  const out = reads.human(input, scope);
  assert.match(out, /^999 ├── \[not included\] \(\+2 beneath\)$/m);
  assert.doesNotMatch(out, /998|997/);
  assert.match(out, /102 └── d/);
});

test('a withheld node stays as structure when something beneath it is allowed', () => {
  const input = ['101 root', '999 ├── a', '998 │   ├── b', '102 │   └── visible'].join('\n');
  const out = reads.human(input, scope);
  assert.match(out, /999 ├── \[not included\] \(\+1 beneath\)/);
  assert.match(out, /102 │   └── visible/);
});

test('a withheld journal header in Linked References keeps its name', () => {
  const input = ['Linked References (1)', '400 x', '101 └── note under the ref'].join('\n');
  const out = reads.human(input, scope, { flat: false });
  assert.match(out, /400 \[not included: Another Page\]/);
});

test('Referenced Entities rows are tallied, even in show', () => {
  const input = ['101 root', 'Referenced Entities (3)', '102 -> keep', '901 -> a', '300 -> b'].join('\n');
  const out = reads.human(input, scope);
  assert.match(out, /^Referenced Entities \(1\)$/m);
  assert.match(out, /^… 1 not included, 1 excluded …$/m);
});

test('breadcrumbs keep their markers; they are ancestors, not descendants', () => {
  const input = ['999 > a', '998   > b', '101 target'].join('\n');
  const out = reads.human(input, scope);
  assert.strictEqual((out.match(/not included/g) || []).length, 2);
});

test('json in flat mode drops top-level stubs into a tally, nested ones stay', () => {
  const input = JSON.stringify({ data: { items: [
    { 'db/id': 901, 'block/title': 'x' },
    { 'db/id': 800, 'block/title': 'y' },
    { 'db/id': 101, 'block/title': 'keep', 'block/refs': [{ 'db/id': 902 }] },
  ] } });
  const res = reads.json(input, scope, { flat: true });
  const items = JSON.parse(res.text).data.items;
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0]['block/refs'][0].access, 'not included');
  assert.deepStrictEqual(res.stats.tally, { 'not included': 1, excluded: 1 });
});

test('json filtering marks withheld nodes with their category at any depth', () => {
  const input = JSON.stringify({
    status: 'ok',
    data: {
      root: {
        'db/id': 101, 'block/title': 'keep',
        kids: [
          { 'db/id': 999, 'block/title': 'drop' },
          { 'db/id': 800, 'block/title': 'also drop' },
        ],
      },
    },
  });
  const res = reads.json(input, scope);
  assert.ok(res.ok);
  assert.match(res.text, /keep/);
  assert.doesNotMatch(res.text, /"block\/title":"drop"/);
  assert.match(res.text, /"access":"not included"/);
  assert.match(res.text, /"access":"excluded"/);
});

test('unparseable json is declined, not passed through', () => {
  assert.strictEqual(reads.json('not json at all', scope).ok, false);
});

test('aggregates are recognised, projections are not', () => {
  assert.ok(reads.isAggregate('1968\n'));
  assert.ok(reads.isAggregate('[[1 2] [3 4]]\n'));
  assert.ok(!reads.isAggregate('[182 "Claude\'s Workspace"]\n'));
});

// --- writes ----------------------------------------------------------------

const cfg = {};

test('a content write inside the workspace is allowed', () => {
  assert.strictEqual(writes.check(cfg, scope, 'upsert block', ['--target-id', '200']).allow, true);
});

test('a content write outside the workspace is declined', () => {
  const v = writes.check(cfg, scope, 'upsert block', ['--target-id', '999']);
  assert.strictEqual(v.allow, false);
  assert.match(v.reason, /outside the workspace/);
});

test('a vector of ids is declined if any one is outside', () => {
  const v = writes.check(cfg, scope, 'remove block', ['--id', '[200,999]']);
  assert.strictEqual(v.allow, false);
});

test('vocabulary writes are declined outright', () => {
  for (const c of ['upsert tag', 'upsert property', 'remove tag', 'remove property']) {
    assert.strictEqual(writes.check(cfg, scope, c, ['--target-id', '200']).allow, false, c);
  }
});

test('graph-level commands are declined outright', () => {
  for (const c of ['graph create', 'graph remove', 'graph import', 'graph backup remove']) {
    assert.strictEqual(writes.check(cfg, scope, c, []).allow, false, c);
  }
});

test('a write naming no target is declined', () => {
  const v = writes.check(cfg, scope, 'upsert page', ['--title', 'New Free-standing Page']);
  assert.strictEqual(v.allow, false);
  assert.match(v.reason, /names no target/);
});

test('an unrecognised write command is declined rather than guessed at', () => {
  assert.strictEqual(writes.check(cfg, scope, 'upsert something-new', ['--target-id', '200']).allow, false);
});

// --- closure ---------------------------------------------------------------

test('descendants includes the seed and walks transitively', () => {
  const childrenOf = new Map([[1, [2, 3]], [3, [4]]]);
  const d = descendants(childrenOf, [1]);
  assert.deepStrictEqual([...d].sort((a, b) => a - b), [1, 2, 3, 4]);
});

// Graph for the embed cases: 1 is an included block with child 2, which
// embeds 10 (child 11). 10's subtree lives elsewhere and was never included.
// 20 embeds the excluded 30. 40 is a workspace block embedding 50.
function embedFixture() {
  const childrenOf = new Map([[1, [2]], [10, [11]], [11, [12]], [30, [31]], [50, [51]]]);
  const allowed = new Set([1, 2, 20, 40]);
  const outSet = new Set([30, 31]);
  const wsSet = new Set([40]);
  return { childrenOf, allowed, outSet, wsSet };
}
const sorted = (s) => [...s].sort((a, b) => a - b);

test('an embed on an included block brings its source subtree into scope', () => {
  const f = embedFixture();
  widen(f.childrenOf, f.allowed, f.outSet, f.wsSet, { links: [[2, 10]] });
  assert.deepStrictEqual(sorted(f.allowed), [1, 2, 10, 11, 12, 20, 40]);
});

test('embeds chain: embedded content that embeds is followed too', () => {
  const f = embedFixture();
  f.childrenOf.set(60, [61]);
  widen(f.childrenOf, f.allowed, f.outSet, f.wsSet, { links: [[2, 10], [12, 60]] });
  assert.ok(f.allowed.has(60) && f.allowed.has(61));
});

test('an embed never overrides an exclude — deny still wins', () => {
  const f = embedFixture();
  widen(f.childrenOf, f.allowed, f.outSet, f.wsSet, { links: [[20, 30]] });
  assert.ok(!f.allowed.has(30) && !f.allowed.has(31));
});

test('an excluded subtree inside an embedded source stays withheld', () => {
  const f = embedFixture();
  f.outSet.add(12);
  widen(f.childrenOf, f.allowed, f.outSet, f.wsSet, { links: [[2, 10]] });
  assert.ok(f.allowed.has(11) && !f.allowed.has(12));
});

test('an embed authored inside the workspace does not widen scope', () => {
  const f = embedFixture();
  widen(f.childrenOf, f.allowed, f.outSet, f.wsSet, { links: [[40, 50]] });
  assert.ok(!f.allowed.has(50) && !f.allowed.has(51));
});

test('an embed on a withheld block does not widen scope', () => {
  const f = embedFixture();
  widen(f.childrenOf, f.allowed, f.outSet, f.wsSet, { links: [[99, 10]] });
  assert.ok(!f.allowed.has(10));
});

// Page references: 70 is an included page; 80 and 90 are journal blocks
// outside scope. 80 references 70 and has a child 81; 90 references a page
// that was never included. 75 is an alias entity of 70.
function refFixture() {
  const f = embedFixture();
  f.childrenOf.set(80, [81]);
  f.allowed.add(70);
  return { ...f, pages: new Set([70, 75, 95]) };
}

test('a block referencing an included page joins scope with its descendants', () => {
  const f = refFixture();
  widen(f.childrenOf, f.allowed, f.outSet, f.wsSet, { refs: [[80, 70], [90, 95]], pages: f.pages });
  assert.ok(f.allowed.has(80) && f.allowed.has(81));
  assert.ok(!f.allowed.has(90));
});

test('a reference to an included block, not a page, does not widen scope', () => {
  const f = refFixture();
  widen(f.childrenOf, f.allowed, f.outSet, f.wsSet, { refs: [[80, 2]], pages: f.pages });
  assert.ok(!f.allowed.has(80));
});

test('a referencing block under an exclude tag stays withheld', () => {
  const f = refFixture();
  f.outSet.add(81);
  widen(f.childrenOf, f.allowed, f.outSet, f.wsSet, { refs: [[80, 70]], pages: f.pages });
  assert.ok(f.allowed.has(80) && !f.allowed.has(81));
});

test('an alias shares its page’s scope, and references to the alias count', () => {
  const f = refFixture();
  widen(f.childrenOf, f.allowed, f.outSet, f.wsSet, { aliases: [[70, 75]], refs: [[80, 75]], pages: f.pages });
  assert.ok(f.allowed.has(75) && f.allowed.has(80));
});

test('rules feed each other: a referencing block’s embed is followed', () => {
  const f = refFixture();
  widen(f.childrenOf, f.allowed, f.outSet, f.wsSet, { refs: [[80, 70]], links: [[81, 10]], pages: f.pages });
  assert.ok(f.allowed.has(10) && f.allowed.has(12));
});

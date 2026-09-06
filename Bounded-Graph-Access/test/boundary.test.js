'use strict';

const test = require('node:test');
const assert = require('node:assert');

const reads = require('../src/reads');
const writes = require('../src/writes');
const upstream = require('../src/upstream');

const scope = {
  allowed: new Set([100, 101, 102]),
  // 300 and 800 sit under an excludeTag — a deliberate decision.
  // 400, 900-999 were simply never pulled into scope — no decision at all.
  excluded: new Set([300, 800]),
  workspace: new Set([200, 201]),
  workspaceRoot: 200,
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

test('a run of flat not-included rows collapses to one line', () => {
  const input = ['901  a', '902  b', '903  c', '904  d'].join('\n');
  const out = reads.human(input, scope);
  assert.match(out, /… 4 not included …/);
  assert.doesNotMatch(out, /901/);
});

test('a run mixing excluded and not-included rows splits at the boundary', () => {
  // 800 is excluded; the rest are merely not included. One label per category,
  // so the excluded row breaks the collapse in two rather than joining it.
  const input = ['901  a', '902  b', '903  c', '800  d', '904  e', '905  f', '906  g'].join('\n');
  const out = reads.human(input, scope);
  assert.strictEqual((out.match(/… 3 not included …/g) || []).length, 2);
  assert.match(out, /800.*\[excluded\]/);
});

test('a short run keeps its ids', () => {
  const out = reads.human(['901  a', '902  b'].join('\n'), scope);
  assert.match(out, /901/);
  assert.doesNotMatch(out, /…/);
});

test('tree lines never collapse — indentation is the information', () => {
  const input = ['999 ├── a', '998 ├── b', '997 └── c'].join('\n');
  const out = reads.human(input, scope);
  assert.doesNotMatch(out, /…/);
  assert.strictEqual((out.match(/not included/g) || []).length, 3);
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

const cfg = { workspacePage: "claude's workspace" };

test('a content write inside the workspace is allowed', () => {
  assert.strictEqual(writes.check(cfg, scope, 'upsert block', ['--target-id', '200']).allow, true);
});

test('a content write outside the workspace is declined, and says so as such', () => {
  const v = writes.check(cfg, scope, 'upsert block', ['--target-id', '999']);
  assert.strictEqual(v.allow, false);
  assert.match(v.reason, /^out of bounds:/);
  assert.match(v.reason, /outside the writable subtree/);
});

test('a vector of ids is declined if any one is outside', () => {
  const v = writes.check(cfg, scope, 'remove block', ['--id', '[200,999]']);
  assert.strictEqual(v.allow, false);
  assert.match(v.reason, /999/);
});

test('vocabulary writes are unsupported — no subtree contains the change', () => {
  for (const c of ['upsert tag', 'upsert property', 'remove tag', 'remove property']) {
    const v = writes.check(cfg, scope, c, ['--target-id', '200']);
    assert.strictEqual(v.allow, false, c);
    assert.match(v.reason, /^unsupported:/, c);
  }
});

test('graph-level commands are unsupported', () => {
  for (const c of ['graph create', 'graph remove', 'graph import', 'graph backup remove']) {
    const v = writes.check(cfg, scope, c, []);
    assert.strictEqual(v.allow, false, c);
    assert.match(v.reason, /^unsupported:/, c);
  }
});

test('a write naming no target is declined as free-standing', () => {
  const v = writes.check(cfg, scope, 'upsert block', ['--content', 'orphan']);
  assert.strictEqual(v.allow, false);
  assert.match(v.reason, /^out of bounds:/);
  assert.match(v.reason, /free-standing/);
});

test('an unrecognised write command is declined rather than guessed at', () => {
  const v = writes.check(cfg, scope, 'upsert something-new', ['--target-id', '200']);
  assert.strictEqual(v.allow, false);
  assert.match(v.reason, /^unsupported:/);
});

// --- writes that need to resolve a name or uuid ----------------------------
//
// resolveTargets asks the graph. These stub that lookup rather than spawning
// the real CLI, so the rules can be tested on their own terms.

const KNOWN_PAGES = { "claude's workspace": 200, 'a page title': 300 };
const KNOWN_UUIDS = { 'uuid-inside': 201, 'uuid-outside': 999 };

function withStubbedGraph(fn) {
  const real = upstream.query;
  upstream.query = (_cfg, edn, inputs) => {
    const [arg] = JSON.parse(inputs);
    return edn.includes(':block/uuid') ? KNOWN_UUIDS[arg] : KNOWN_PAGES[arg];
  };
  try { return fn(); } finally { upstream.query = real; }
}

test('--target-uuid is a real target, not a missing one', () => {
  // It was absent from TARGET_FLAGS, so a legitimate, fully bounded write was
  // declined for "names no target".
  assert.ok(writes.TARGET_FLAGS.includes('--target-uuid'));
  const v = withStubbedGraph(() => writes.check(cfg, scope, 'upsert block', ['--target-uuid', 'uuid-inside']));
  assert.strictEqual(v.allow, true);
});

test('a --target-uuid outside the workspace is still declined', () => {
  const v = withStubbedGraph(() => writes.check(cfg, scope, 'upsert block', ['--target-uuid', 'uuid-outside']));
  assert.strictEqual(v.allow, false);
  assert.match(v.reason, /^out of bounds:/);
});

test('a uuid nothing answers to is an unknown target', () => {
  const v = withStubbedGraph(() => writes.check(cfg, scope, 'upsert block', ['--target-uuid', 'uuid-nobody-has']));
  assert.strictEqual(v.allow, false);
  assert.match(v.reason, /^unknown target:/);
  assert.match(v.reason, /uuid-nobody-has/);
});

test('a --target-page that does not exist is an unknown target', () => {
  const v = withStubbedGraph(() => writes.check(cfg, scope, 'upsert block', ['--target-page', 'No Such Page']));
  assert.strictEqual(v.allow, false);
  assert.match(v.reason, /^unknown target:/);
});

test('upsert page with an unresolvable --page is declined BY RULE as a creation', () => {
  // `upsert page` has no target flags at all — only --id and --page, and on
  // this command --page names the page being written. So this is a request to
  // create a free-standing page, and it is declined as one rather than falling
  // out of the generic "cannot resolve" branch.
  const v = withStubbedGraph(() => writes.check(cfg, scope, 'upsert page', ['--page', 'Cog-Graph test review']));
  assert.strictEqual(v.allow, false);
  assert.match(v.reason, /^out of bounds:/);
  assert.match(v.reason, /would create a new page/);
  assert.match(v.reason, /Cog-Graph test review/);
  assert.doesNotMatch(v.reason, /--target-id/, 'pages do not accept --target-id; do not advise it');
});

test('upsert page on a page that exists is judged on where that page is', () => {
  const inside = withStubbedGraph(() => writes.check(cfg, scope, 'upsert page', ['--page', "Claude's Workspace"]));
  assert.strictEqual(inside.allow, true);

  const outside = withStubbedGraph(() => writes.check(cfg, scope, 'upsert page', ['--page', 'A Page Title']));
  assert.strictEqual(outside.allow, false);
  assert.match(outside.reason, /^out of bounds:/);
});

test('upsert page --id skips the creation rule entirely', () => {
  assert.strictEqual(writes.check(cfg, scope, 'upsert page', ['--id', '200']).allow, true);
});

// --- every message has to teach --------------------------------------------

test('every declined write names the boundary and a command that works', () => {
  const declined = [
    ['upsert block', ['--target-id', '999']],
    ['upsert block', ['--content', 'orphan']],
    ['upsert page', ['--page', 'Brand New Page']],
    ['upsert block', ['--target-page', 'No Such Page']],
  ];
  for (const [command, argv] of declined) {
    const v = withStubbedGraph(() => writes.check(cfg, scope, command, argv));
    assert.strictEqual(v.allow, false, command);
    assert.match(v.reason, /Writable boundary: the page "claude's workspace" \(id 200\)/, command);
    assert.match(v.reason, /Instead: logseq upsert block --target-page/, command);
    assert.match(v.reason, /Nothing was written\./, command);
  }
});

test('every declined write carries one of the four prefixes', () => {
  const PREFIX = /^(out of bounds|unsupported|unknown target|unfilterable): /;
  const cases = [
    ['graph create', []],
    ['upsert tag', ['--target-id', '200']],
    ['upsert nonsense', ['--target-id', '200']],
    ['upsert block', ['--target-id', '999']],
    ['upsert block', ['--content', 'orphan']],
    ['upsert page', ['--page', 'Brand New Page']],
    ['upsert block', ['--target-uuid', 'uuid-nobody-has']],
  ];
  for (const [command, argv] of cases) {
    const v = withStubbedGraph(() => writes.check(cfg, scope, command, argv));
    assert.strictEqual(v.allow, false, command);
    assert.match(v.reason, PREFIX, `${command} ${argv.join(' ')}`);
    assert.doesNotMatch(v.reason, /declining rather than guessing/, 'no editorialising');
  }
});

// The closure itself is pinned in test/closure.test.js.

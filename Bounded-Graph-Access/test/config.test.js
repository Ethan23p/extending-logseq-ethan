'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { applyProfile, DEFAULTS, PACKAGE_CONFIG, PACKAGE_CACHE, PACKAGE_DIR } = require('../src/config');
const { closure } = require('../src/scope');

// --- where the mutable state lives -----------------------------------------

test('config and cache both sit in the package directory', () => {
  assert.ok(PACKAGE_CONFIG.startsWith(PACKAGE_DIR));
  assert.ok(PACKAGE_CACHE.startsWith(PACKAGE_DIR));
  assert.strictEqual(DEFAULTS.cachePath, PACKAGE_CACHE);
});

// --- profiles ---------------------------------------------------------------

const CFG = {
  graph: 'G',
  workspacePage: "claude's workspace",
  activeProfile: 'creative',
  profiles: {
    creative: { include: ['creative'], exclude: ['private'] },
    open: { include: 'all', exclude: ['private'] },
  },
};

test('the active profile supplies include and exclude', () => {
  const out = applyProfile(CFG);
  assert.deepStrictEqual(out.includeTags, ['creative']);
  assert.deepStrictEqual(out.excludeTags, ['private']);
  assert.strictEqual(out.includeAll, false);
});

test('switching the active profile is the only thing that changes', () => {
  const out = applyProfile(Object.assign({}, CFG, { activeProfile: 'open' }));
  assert.strictEqual(out.includeAll, true);
  assert.deepStrictEqual(out.excludeTags, ['private']);
  assert.strictEqual(out.graph, 'G');
});

test('the resolved config carries no profiles block onward', () => {
  assert.strictEqual(applyProfile(CFG).profiles, undefined);
});

test('a config with no profiles is still valid — the flat form stays supported', () => {
  const out = applyProfile({ includeTags: ['creative'], excludeTags: ['private'] });
  assert.deepStrictEqual(out.includeTags, ['creative']);
  assert.strictEqual(out.includeAll, false);
});

test('includeTags: "all" says the same thing a profile\'s include: "all" does', () => {
  const out = applyProfile({ includeTags: 'all' });
  assert.strictEqual(out.includeAll, true);
  assert.deepStrictEqual(out.includeTags, []);
});

test('a profile may override the workspace page, lowercased for :block/name', () => {
  const out = applyProfile(Object.assign({}, CFG, {
    profiles: Object.assign({}, CFG.profiles, {
      creative: { include: ['creative'], exclude: [], workspacePage: "Claude's Workspace" },
    }),
  }));
  assert.strictEqual(out.workspacePage, "claude's workspace");
});

// --- the "all" posture ------------------------------------------------------

// 1 is excluded and unnamed; 3 refs it. 5 is unrelated to everything.
const OPEN = {
  parentEdges: [[2, 1], [4, 3]],
  refEdges: [[3, 1]],
  includeSeeds: [],
  excludeSeeds: [1],
  workspaceSeeds: [9],
  named: [9],
  includeAll: true,
};

test('include "all" admits a node that no tag and no ref would have reached', () => {
  const { admits } = closure(OPEN);
  assert.ok(admits(5), 'a node with no anchor above it is still visible');
});

test('include "all" still subtracts the exclude closure', () => {
  const { admits } = closure(OPEN);
  assert.ok(!admits(1), 'the exclude-tagged node');
  assert.ok(!admits(2), 'and its descendants');
});

test('include "all" still honours the refs-to-excluded rule', () => {
  const { admits } = closure(OPEN);
  assert.ok(!admits(3), 'refs an excluded node whose title is its content');
  assert.ok(!admits(4), 'and takes its descendants with it');
});

test('include "all" does not widen what may be written', () => {
  const { workspace } = closure(OPEN);
  assert.deepStrictEqual([...workspace], [9]);
});

test('include "all" reports itself rather than materialising every id', () => {
  const sets = closure(OPEN);
  assert.strictEqual(sets.allowAll, true);
  assert.strictEqual(sets.allowed.size, 0, 'no universe was enumerated');
});

test('includeTags: [] is workspace-only, which is the opposite of "all"', () => {
  // The gap the "all" posture exists to close: an empty tag list yields the
  // workspace and nothing else.
  const { admits } = closure(Object.assign({}, OPEN, { includeAll: false }));
  assert.ok(!admits(5));
  assert.ok(admits(9));
});

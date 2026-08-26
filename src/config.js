'use strict';

// Exposure policy and proxy settings.
//
// The policy lives here rather than being hardcoded so tests can exercise the
// mechanism against harmless tags. See docs/adr/0004-exposure-policy-semantics.md
// for what these mean; changing them changes what agents can read.

const DEFAULTS = {
  graph: 'Logseq-DB-Aurelius',

  // Rule 2 of the precedence table: nodes carrying one of these tags — or any
  // tag extending one — are exposed, along with their descendants.
  allowTags: ['creative', 'Projects', 'Blog-Content'],

  // Rule 1: tags whose nodes are withheld along with their descendants.
  denyTags: ['private'],

  // Rule 1, the node-not-a-tag case. Each id withholds four things: itself, its
  // descendants, nodes referencing it, and the descendants of those referrers.
  // Part four is not optional — see ADR-0004.
  denyNodes: [2238], // Mental Health Diary

  // Writes must land under this tag. ADR-0003.
  workspaceRootTag: "Claude's Workspace",

  port: Number(process.env.LOGSEQ_SCOPE_PORT || 45180),
  idleTimeoutMs: Number(process.env.LOGSEQ_SCOPE_IDLE_MS || 30 * 60 * 1000),

  // Where the proxy leaves the last withholding notice for a PostToolUse hook
  // to surface. The proxy cannot reach the CLI's stderr itself.
  noticePath: (process.env.TEMP || '/tmp') + '/logseq-scope-notice.json',

  // thread-api methods that return bulk data with no per-node structure worth
  // redacting. Refused rather than filtered — "the whole graph minus 49,000
  // nodes" is not a coherent operation. ADR-0002 / VIABILITY §3.
  refusedMethods: new Set([
    'thread-api/export-db-binary',
    'thread-api/export-edn',
    'thread-api/export-get-all-page->content',
    'thread-api/export-get-debug-datoms',
    'thread-api/datoms',
    'thread-api/get-initial-data',
    'thread-api/build-graph',
  ]),
};

function load(overrides = {}) {
  return { ...DEFAULTS, ...overrides };
}

module.exports = { DEFAULTS, load };

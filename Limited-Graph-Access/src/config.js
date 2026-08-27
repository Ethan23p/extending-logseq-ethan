'use strict';

// Policy and proxy settings.
//
// The policy lives here rather than being hardcoded so tests can exercise the
// mechanism against harmless nodes. See docs/adr/0007-inclusion-by-association.md
// for what these mean; changing them changes what agents can read.
//
// All three sets are resolved by node title at startup and widened by
// `specialisationsOf` — association with a node that extends `creative` counts
// as association with `creative`. They are sets because the shape should not
// change if a second designated node is ever wanted; there is one of each today.

const DEFAULTS = {
  graph: 'Logseq-DB-Aurelius',

  // Rule 2: nodes associated with one of these — by tag, reference or link —
  // are included, along with their descendants and residents.
  inclusionTargets: ['creative'],

  // Rule 1: association with one of these excludes, and outranks inclusion
  // wherever both reach.
  exclusionTargets: ['private'],

  // Writes must land under one of these. ADR-0003. Note this is *not* the
  // association test the two sets above use: mentioning the workspace must not
  // grant write access to the mentioning node, so writes.js matches
  // `:block/tags` and containment rather than `:block/refs`.
  workspaceTargets: ["Claude's Workspace"],

  port: Number(process.env.LOGSEQ_SCOPE_PORT || 45180),
  idleTimeoutMs: Number(process.env.LOGSEQ_SCOPE_IDLE_MS || 30 * 60 * 1000),

  // Where the proxy leaves the last withholding notice for a PostToolUse hook
  // to surface. The proxy cannot reach the CLI's stderr itself.
  noticePath: (process.env.TEMP || '/tmp') + '/logseq-scope-notice.json',

  // The read surface, default-deny: a method absent from this table is refused.
  // ADR-0008.
  //
  // Every entry was observed in a capture of the CLI's own read commands
  // (2026-08-27) — `list`, `search`, `show`, `query`, `graph info` — so
  // default-deny costs no capability the CLI actually offers. The value names
  // which filtering pattern applies:
  //
  //   'query'  — constrain the request, then check the rows that come back
  //   'result' — filter the response; the request has no place to put a policy
  //
  // A method that shows up later fails loudly and gets a decision, which is the
  // whole point of the flip. Bulk methods (`datoms`, the `export-*` family,
  // `get-initial-data`, `build-graph`) are absent deliberately: "the whole graph
  // minus 49,000 nodes" is not a coherent operation. So is `validate-db`, which
  // is maintenance rather than browsing and reports over the entire graph.
  readMethods: new Map([
    ['thread-api/q', 'query'],
    ['thread-api/pull', 'result'],
    ['thread-api/cli-list-pages', 'result'],
    ['thread-api/cli-list-tags', 'result'],
    ['thread-api/cli-list-properties', 'result'],
    ['thread-api/cli-list-tasks', 'result'],
    ['thread-api/cli-list-nodes', 'result'],
    ['thread-api/cli-list-assets', 'result'],
    ['thread-api/get-block-refs', 'result'],
    // Not seen in the capture — `show --page-hierarchy` went through `pull` —
    // but it is a bounded, node-shaped read of the same family as get-block-refs.
    // Listed so a path we did not exercise does not fail; drop it if it stays
    // unused.
    ['thread-api/get-block-parents', 'result'],
  ]),
};

function load(overrides = {}) {
  return { ...DEFAULTS, ...overrides };
}

module.exports = { DEFAULTS, load };

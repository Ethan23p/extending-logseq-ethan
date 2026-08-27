# Viability: why this design, on this mechanism

Written 2026-08-23 at idea-validation stage; revised 2026-08-27 after the
question it asked was answered. **The answer is yes** — v0.1 was built and
worked, and a full mechanism survey of the Logseq source confirmed the choice
of enforcement point. This document is now the standing argument: why the
boundary sits where it sits, what was measured, and what was ruled out. Assume
the reader is a fresh Claude with no memory of the conversations that produced
it.

## Read this first, in this order

1. [CONTEXT.md](../CONTEXT.md) — vocabulary. Terms are used precisely
   throughout.
2. [v0.2/MODEL.md](v0.2/MODEL.md) — the agreed domain model and policy. The
   code in `src/` is v0.1 and does not match it yet.
3. This document — why the design is shaped the way it is.
4. [research/tag-scoped-graph-access.md](research/tag-scoped-graph-access.md) —
   the primary-source evidence record, kept as written. §7 corrects §1.3; read
   §7 before trusting anything earlier about MCP or the HTTP API.
5. The ADRs, in numeric order. 0007 supersedes 0004 (kept as a marked record);
   0008 amends 0002's filtering section. The rest hold as written.

`CLAUDE.md` in the workspace root carries hard-won CLI facts. Trust it over
memory.

## The bar

Ethan's, in his words: agents should be able to peruse and query the creative
parts of the graph "without context pollution and privacy being a concern,"
through a **reasonable, typical** extension of Logseq or Claude Code — not a
hack — that does not hamper the agent's capacity for browsing and searching.
Ideally the CLI's extensive self-docs stay usable and reliable. Filtering may
constrain the query or run after the fact semi-transparently; both are
acceptable, and MODEL.md partitions the calls between them.

## Why the boundary is a proxy on `/v1/invoke`

Every CLI read and write funnels through one chokepoint — `POST /v1/invoke` on
the db-worker-node server — and the CLI, when `LOGSEQ_CLI_BASE_URL` is set,
skips server discovery entirely and sends 100% of its traffic to that URL.
Verified end to end in the research pass. A proxy there:

- preserves the CLI untouched, so its self-docs, abstractions
  (search-vs-pull, `linked-references`), and UX remain true for the agent —
  the "don't hamper browsing" requirement, satisfied by not interfering;
- sees every call, so both patterns are implementable at one address;
- is the intended extension point (the env var exists for this), catches
  absolute-path invocations a `PATH` shim would miss, and renames nothing.

**The 2026-08-27 source survey confirmed it is the only zero-fork enforcement
point.** The daemon has no startup flag, no env hook, no config key, no
middleware, and no conn-wrapping facility; `cli.edn` has no filter key;
plugins cannot intercept. One genuinely better mechanism exists *inside* the
bundle: the worker's thread-api registry is a single dispatch table, and
Logseq's own publishing code (`filter-only-public-pages-and-blocks`) already
implements structurally this policy with `d/filter` — about twenty lines at
that layer would replace all query rewriting and result filtering. It is
unreachable without forking and rebuilding Logseq, which fails the
"reasonable, typical extension" bar. It remains the right escalation if this
ever needs to be a real boundary, and its entity-closure code is a ready crib.

**Alternatives evaluated and set aside** (2026-08-27 pass): Claude Code hooks
alone cannot redact what a tool returns, so they hold their supporting role
(environment wiring, lifecycle, notices) and nothing more; the Electron API
server (`127.0.0.1:12315`, `/api` + `/mcp`) is token-gated but exposes the
whole plugin API with no interception point, so filtering it means rebuilding
the proxy against a worse surface; a custom scoped MCP server over `/v1/invoke`
is the one live rival — a clean, minimal control surface at the cost of
re-owning every Logseq abstraction — and is held as a possible *second door
over the same policy core*, not a replacement. A markdown mirror fails on
read/write asymmetry. Separate graphs were ruled out by Ethan up front.

**Mind which server the proxy fronts.** Logseq runs two HTTP listeners. The
app's API menu (`127.0.0.1:12315`) is the token-gated Electron server — *not*
it. The env var addresses the db-worker-node server, whose port is per-session
(58944, 62041, 59415 on successive dates); the proxy discovers it. Do not add
Logseq's own MCP server to Claude Code's config: it reaches the same data
through a door none of this covers.

## What was measured

**The policy is expressible, cheaply.** The inclusion test is one query using
Logseq's shipped recursive rules; the closure over all 48,385 `parent`
relationships runs in ~64 ms of JS against ~2.6 s for the recursive-rule
equivalent (ADR-0006). An `:block/updated-at` probe makes revalidation cost
milliseconds, so steady state is ~0 overhead per query, ~0.4 s on the first
query after a graph edit, ~0.6 s cold (ADR-0005 covers lifecycle; a detached
child surviving its spawning hook's exit on Windows is verified).

**The pattern partition is structural, not incidental.** Half the read surface
carries no query position (`cli-list-*`, `get-block-refs`,
`get-block-parents`), and `pull` is worse than that: the server post-processes
every pull through `with-parent`, which re-pulls every `refs` target with a
full `[*]` selector after the request's own selector is honoured — so for
`pull`, constraining the request can never suffice and post-filtering is
mandatory, permanently. Even inside `q`, `:where` binds which nodes get named
while `pull` decides how much neighbourhood returns with them (verified: a
correctly scoped query still returns untagged siblings through
`:block/_page`). Hence MODEL.md's partition: constrain `q`, post-filter the
rest, refuse the bulk methods — and since the CLI never calls `datoms`,
`transact`, `get-blocks`, or `search-blocks`, a default-deny allowlist costs
no capability at all.

**The write gate is call-level and op-shaped.** "Does this write land under
the workspace?" is answerable from the arguments alone, before the call — but
only if the one admitted method (`apply-outliner-ops`) is gated op by op: it
carries a nested `:transact` op (raw tx-data) and `:batch-import-edn`, which
must be denied by name. Op vocabulary and target positions are
source-verified; see MODEL.md's table.

**Current baseline (2026-08-27, post-reorganisation):** 42 nodes associated
with `creative`, 22 with `private`, `refs` and `tags` counts identical for
both — the association collapse changes semantics without changing a single
crossing today. Counts drift; re-measure rather than diff (CLAUDE.md fact 9).

## Environment

- Graph: `Logseq-DB-Aurelius` (`Logseq-MD-Desktop` is the old markdown one).
  Names drift; re-run `logseq graph list`.
- Real CLI: `/c/Users/Ethan/bin/logseq` — itself a bash shim to
  `.../WindowsApps/logseq.cmd` (CLAUDE.md fact 12).
- Node v22.19.0.
- Designated nodes: `creative` (57474), `private` (39444), `Claude's
  Workspace` (182). Ids survive reorganisation but confirm titles still
  resolve before trusting them.

## Gotchas that cost time

Every item confirmed against the live graph; the workspace CLAUDE.md carries
the full list with verification recipes.

- Ending `:in` with `%` makes the CLI append its own ruleset; you then cannot
  pass your own. `:in $ %` gets the built-in rules — usually what you want.
- `:db/id` cannot be an attribute in `:where`; bind ids via `--inputs`.
- Default `--timeout-ms` (10s) is far too short for recursive `parent`
  queries; use 180000. The flat-edges-plus-JS-closure approach avoids the
  problem entirely.
- `server-start-failed: db-worker-node failed to publish health` is transient;
  wait and retry.

## Deliberately deferred

**Security.** Guardrail, not sandbox: make scoped access the easiest path for
a cooperating Claude, revisit hardening only if this gets built out.
Concretely deferred: denying absolute-path calls to the real binary; closing
the unauthenticated `/v1/invoke` door against other local processes; the
CLI's self-spawn escape (if `LOGSEQ_CLI_BASE_URL` goes missing it silently
spawns an unproxied daemon — known, accepted).

**A markdown mirror.** Ethan wants one for a different purpose; it is
explicitly not part of this design.

**A scoped MCP door.** See alternatives above — a possible future second
interface over the same policy core, not current work.

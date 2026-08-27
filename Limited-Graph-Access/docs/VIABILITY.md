# Viability: can Logseq, as it stands, give agents scoped read access?

Written 2026-08-23, reframed 2026-08-25 against Ethan's clarified vision.
Assume the reader is a fresh Claude with no memory of the conversation that
produced it.

**This project is at idea-validation stage.** The question is not "how do we
build it" but "is this worth building at all, given what Logseq currently
supports?" Read this document before any of the ADRs — they record design
decisions that are only meaningful if the answer here is yes.

## Read this first, in this order

1. [CONTEXT.md](../CONTEXT.md) — vocabulary. Terms are used precisely
   throughout; `node`, `seed`, `scope`, `redaction`, `guardrail` all mean
   specific things.
2. This document — what is settled and what is not.
3. [research/tag-scoped-graph-access.md](research/tag-scoped-graph-access.md) —
   the primary-source investigation. §7 corrects §1.3; read §7 before trusting
   anything earlier about MCP or the HTTP API.
4. The ADRs, in numeric order. All six are accepted as of 2026-08-25.

`CLAUDE.md` in the repo root carries hard-won CLI facts. Trust it over memory.

## What "viable" means here

Ethan's bar, in his words: agents should be able to peruse and query the
creative parts of the graph "without context pollution and privacy being a
concern," and the mechanism should be a **reasonable, typical** extension of
Logseq or Claude Code — not a hack. Filtering may either happen inside Logseq
(withheld nodes never leave) or after the fact and semi-transparently
(`n results, m omitted`). Both are acceptable to him; that is a real
relaxation, and it widens the set of mechanisms that qualify.

So viability turns on four questions.

| # | Question | Verdict |
|---|---|---|
| 1 | Can the allow policy be expressed against the graph at all? | **Yes** — verified, one query |
| 2 | Is there a place to put the filter that isn't a hack? | **Yes** — `LOGSEQ_CLI_BASE_URL`, decided |
| 3 | Does filtering there cover what an agent would do? | **Yes, by redaction** — query clauses alone cannot |
| 4 | Is the write rule achievable? | **Yes** — trivially |

### 1. The allow policy is one query — verified

This is the load-bearing result and it came out well. `"memory"` unscoped
returns 257 nodes; scoped returns 1.

```
logseq query --graph Logseq-DB-Aurelius --timeout-ms 180000 \
  --query '[:find (count ?b) :in $ % :where
            [?b :block/title ?t] [(clojure.string/includes? ?t "memory")]
            (or-join [?b] (tags ?b ["creative"])
                          (and (parent ?a ?b) (tags ?a ["creative"])))]'
```

- `(parent ?ancestor ?descendant)` — transitive, shipped with Logseq, argument
  order as shown.
- `(tags ?b ["creative"])` — takes a **vector** of tag titles, and honours
  `class-extends`, so declaring `#fiction extends #creative` gets subclass
  coverage free.

Nothing needed to be invented for this. Logseq ships the recursive rule.

### 2. Where the filter goes — settled

**`LOGSEQ_CLI_BASE_URL` pointed at a local filtering proxy.** Decided by Ethan
on 2026-08-25; see [ADR-0002](adr/0002-scoped-cli-wrapper.md), now accepted.
The CLI reads the env var and skips server discovery entirely, so the proxy
sits on the one path every CLI read takes. It is the intended extension point,
it catches absolute-path invocations that a `PATH` shim would miss, and nothing
gets renamed.

**Mind which server it fronts.** Logseq runs two HTTP listeners in the same
Electron process. The one in the app's API menu — `127.0.0.1:12315`, plus
`/mcp` — is **not** it; that is the token-gated Electron API server. The env
var addresses the db-worker-node server, whose port is assigned per session:
58944 when research §1.3 was captured, 62041 on 2026-08-25. The proxy must
discover it. See the table in ADR-0002.

Lifecycle is settled too: a `PreToolUse` hook starts the proxy on demand and it
exits when idle, so nothing runs permanently and nothing needs managing — see
[ADR-0005](adr/0005-proxy-lifecycle.md). Verified 2026-08-25 that a detached
child survives its spawning hook's exit on Windows, which is the load-bearing
assumption.

**Interaction cost is not a problem.** A naive design revalidates the scope set
per request at ~5 s. Two measurements remove that: the closure runs in 64 ms
outside Datalog ([ADR-0006](adr/0006-closure-computed-outside-datalog.md)), and
`:block/updated-at` gives a revalidation probe costing milliseconds in-proxy. So
steady state is ~0 overhead per query, ~0.4 s on the first query after a graph
edit, ~0.6 s on a cold start.

### 3. Half the read surface does not accept a query

The tempting shape is "compile the allow policy into a `:where` clause and let
Logseq do the rest." That works for two of the four CLI read commands and not
the other two — and the reason it fails is structural, not incidental.

| command | `thread-api` method | accepts a query? |
|---|---|---|
| `query` | `q` | yes — Datalog |
| `search block\|page\|tag` | `q` | yes — also Datalog |
| `show` | `pull`, `q`, `get-block-refs`, `get-block-parents` | partly |
| `list page\|tag\|node…` | `cli-list-*` | no |

_(Sourced from research §1.4, verified by grepping `Transport.` across the CLI's
`search.ml`, `list_command.ml` and `show.ml`.)_

Search compiling to `q` rather than hitting a separate full-text index is a
pleasant surprise and widens what a query clause covers. But:

**`list *` has no query position.** `cli-list-*` are purpose-built methods whose
arguments are filters like `--tags`. There is nothing to inject into.

**`show` calls `pull` directly** — an entity id and a pattern, no `:where` at
all, so again no query position. And even *inside* `q`, `:where` and `pull` are
two languages doing two jobs. `:where` binds variables; `pull` then walks
outward from whatever got bound, following the edges the pattern names,
reverse edges included. The policy constrains **which nodes get named, not how
much neighbourhood returns with them**. Verified:

```clojure
[:find (pull ?p [:db/id {:block/_page [:db/id :block/title]}])
 :where (tags ?b ["creative"]) [?b :block/page ?p]]
```

This binds only `#creative` nodes and still returns every block on the journal
page, untagged siblings included. `?p` genuinely satisfies the policy — it *is*
the page of a creative node — and then `pull` expands it. This is not a Logseq
shortcoming; pull behaves this way in Datascript and Datomic alike.

**So the policy has to be expressed as a set of node ids, not as a query
clause.** An id set does not care what shape the request was: by the time a
result exists it is nodes carrying `:db/id`, and the only question is
membership. That one mechanism covers `q`, `pull` and `cli-list-*` identically.
Compiling the policy into `:where` as well remains worth doing for `query` and
`search` — withheld nodes are then never retrieved or ranked — but it is an
optimisation layered on top, not the thing that makes this work.

This is what settles the shape of the whole design, and it is why redaction is
listed first among equals rather than as a backstop.

**One wrinkle in building the id set: link nodes.** A node carrying
`:block/link` has an empty title and borrows its content from a target
elsewhere. The shipped `tags` rule excludes them
(`[(missing? $ ?b :block/link)]`), so a link node is never in scope *by tag* —
but one that is a *descendant* of a seed is in scope via the `parent` branch,
while its target may not be. Judge link nodes by their target's `db/id`, not
their own. 481 exist.

**Seven methods get refused rather than filtered.** `export-db-binary`,
`export-edn`, `export-get-all-page->content`, `export-get-debug-datoms`,
`datoms`, `get-initial-data`, `build-graph` return bulk data with no per-node
structure worth redacting. Refusing them is not a security posture — "export
the whole graph minus 49,000 nodes" is not a coherent operation. If a scoped
export ever becomes useful it is a feature to build, not a filter to apply.

### 4. The write rule is easy

Write limiting is call-level: "does this write target something under the
workspace root?" is answerable from the arguments alone, before the call, with
no result filtering at all. See
[ADR-0003](adr/0003-writes-confined-to-a-workspace-root.md). Nothing here is in
doubt.

## Environment

- Graph: `Logseq-DB-Aurelius` (the other graph, `Logseq-MD-Desktop`, is the old
  markdown one — not the target). Names drift; re-run `logseq graph list`.
- Real CLI: `/c/Users/Ethan/bin/logseq`, which is **itself a bash shim** to
  `C:/Users/Ethan/AppData/Local/Microsoft/WindowsApps/logseq.cmd`.
- Node v22.19.0 available.
- Workspace root for writes: the tag **`Claude's Workspace`**, db/id 182
  (formerly a page, converted to a tag by Ethan on 2026-08-23).
- Scale: 50,184 nodes, 1,957 pages (2026-08-25). Grows daily — see the
  drift table in [ADR-0004](adr/0004-exposure-policy-semantics.md).

## Gotchas that cost time

Every item confirmed by running it against the live graph.

- Ending `:in` with `%` makes the CLI append its own ruleset; you then cannot
  pass your own. `:in $ %` gets you the built-in rules — which is what you want.
- `:db/id` **cannot** be used as an attribute in `:where`. Bind entity ids
  through `:in` and `--inputs '[57452]'`.
- Default `--timeout-ms` is 10000 and is **far** too short for recursive
  `parent` queries over this graph. Use 180000.
- The db-worker sometimes fails with `server-start-failed: db-worker-node failed
  to publish health`. Wait a few seconds and retry; it is transient.

## If it validates: rough build order

Not a commitment — a sketch of what the work would look like, so the size of
the bet is visible. Each step ends with something checkable.

1. **Scope query.** Graph name in, set of db/ids out, implementing
   [ADR-0004](adr/0004-exposure-policy-semantics.md). Check: the set contains
   57452 and its descendants, and excludes 57453 (`# Tasks`, an untagged
   sibling on the same journal page).
2. **Redactor.** Walk a parsed CLI result, drop nodes outside scope, resolving
   link nodes to their target's id first. Check: the reverse-pull query above
   returns no siblings.
3. **Interposition.** Whichever of the two candidates in §2 Ethan picks.
4. **Predicate injection** for `query` only; the other subcommands are not
   Datalog and are handled by redaction alone.
5. **Withholding notice.** `n results, m omitted` — count, never identity.
6. **Write check** against the workspace root.

## Deliberately deferred

**Security.** The posture is *guardrail*, not sandbox: make scoped access the
easiest path for a cooperating Claude, and revisit hardening only if this gets
built out. Concretely deferred — a `PreToolUse` deny on absolute-path calls to
the real binary; a strict command allowlist that refuses anything it cannot
fully parse; closing the unauthenticated `/v1/invoke` door against other local
processes. All were designed in an earlier pass and all are premature.

One thing that is *not* deferred, because it is free: **do not add Logseq's own
MCP server to Claude Code's config.** It reaches the same data through a door
none of this covers.

**A markdown mirror of the graph.** Ethan wants one for a different purpose
(keeping a live local projection of a design-doc page next to a project). It is
explicitly not part of exposure — as a mirror it would create an asymmetry
between what Claude reads and what it writes.

**Separate graphs.** Ruled out by Ethan up front. See
[ADR-0001](adr/0001-tag-scoped-exposure-in-a-shared-graph.md).

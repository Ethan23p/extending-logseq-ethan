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
4. The ADRs, in numeric order. Note their `status` fields: two are `proposed`,
   not accepted.

`CLAUDE.md` in the repo root carries hard-won CLI facts. Trust it over memory.

## What "viable" means here

Ethan's bar, in his words: agents should be able to peruse and query the
creative parts of the graph "without context pollution and privacy being a
concern," and the mechanism should be a **reasonable, typical** extension of
Logseq or Claude Code — not a hack. Filtering may be either predicate-based
(withheld nodes never leave Logseq) or post-hoc and semi-transparent
(`n results, m omitted`). Both are acceptable to him; that is a real
relaxation, and it widens the set of mechanisms that qualify.

So viability turns on four questions.

| # | Question | Verdict |
|---|---|---|
| 1 | Can a query express "this node or an ancestor is tagged `#creative`"? | **Yes** — verified |
| 2 | Is there a place to put the filter that isn't a hack? | **Probably** — two candidates, undecided |
| 3 | Does filtering there actually cover what an agent would do? | **Partly** — one known gap |
| 4 | Is the write rule achievable? | **Yes** — trivially |

### 1. The scope predicate works — verified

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

### 2. Where the filter goes — the open architectural question

Two candidates survive, and **this is Ethan's call, not an implementation
detail**. Both are described in [ADR-0002](adr/0002-scoped-cli-wrapper.md),
which is `proposed` rather than accepted precisely because of this fork:

- **`LOGSEQ_CLI_BASE_URL` → filtering proxy.** A documented Logseq env var;
  when set, the CLI skips server discovery and talks to whatever it names.
  Verified working — a proxy was built and a query run through it. Nothing is
  renamed and nothing about the CLI's behaviour changes.
- **`PATH` shim.** A wrapper named `logseq`, placed ahead of the real binary.
  The shell resolves the name, so pipes, `$(…)` and `xargs` all work.

The research doc ranked the proxy first; the earlier ADR chose the shim on a
security argument (an agent can unset an env var) that no longer applies under
the cooperative-guardrail posture. Re-open it.

### 3. Known gap: `pull` escapes the `:where` clause

A correctly scoped `:where` does **not** bound what `pull` returns. Verified:

```clojure
[:find (pull ?p [:db/id {:block/_page [:db/id :block/title]}])
 :where (tags ?b ["creative"]) [?b :block/page ?p]]
```

This binds only `#creative` nodes and still returns every block on the journal
page, untagged siblings included. Reverse-pulls (`:block/_page`,
`:block/_parent`) walk *outward* from a legitimately scoped node.

This is a correctness problem before it is a privacy one, and it is the reason
redaction is worth having even when a predicate is already in place: redaction
does not need to enumerate the escapes, it just drops anything out of scope. It
does not sink viability — it decides the shape.

A second case to handle: **link nodes**. A node carrying `:block/link` has an
empty title and borrows its content from a target elsewhere. The shipped `tags`
rule excludes them (`[(missing? $ ?b :block/link)]`), so a link node is never in
scope *by tag* — but one that is a *descendant* of a seed is in scope via the
`parent` branch, while its target may not be. Judge link nodes by their
target's `db/id`, not their own. 481 exist.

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
- Scale: 49,646 nodes, 1,948 pages.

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

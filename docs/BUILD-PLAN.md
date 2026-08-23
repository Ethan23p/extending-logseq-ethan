# Build plan: the scoped Logseq wrapper

Written 2026-08-23 as a handoff. Assume the reader is a fresh Claude with no
memory of the conversation that produced it.

## Read this first, in this order

1. [CONTEXT.md](../CONTEXT.md) — vocabulary. Terms here are used precisely
   throughout; `node`, `scope set`, `redaction`, `wrapper`, `shim`, `real CLI`
   all mean specific things.
2. [ADR-0002](adr/0002-scoped-cli-wrapper.md) — what is being built and why the
   alternatives lost.
3. [ADR-0003](adr/0003-writes-confined-to-a-workspace-root.md) — the write rule,
   a separate and much simpler mechanism.
4. [research/tag-scoped-graph-access.md](research/tag-scoped-graph-access.md) —
   the primary-source investigation. §7 corrects §1.3; read §7 before trusting
   anything earlier about MCP or the HTTP API.

`CLAUDE.md` in the repo root carries hard-won CLI facts. Trust it over memory.

## Policy — resolved, do not re-derive

Both previously-blocking questions were answered by Ethan on 2026-08-23. The
full semantics live in [ADR-0004](adr/0004-exposure-policy-semantics.md); read
it before writing the scope-set query. Summary:

Precedence, first match wins — **explicit beats inherited**:

1. Explicitly denied (tagged `#private`; is `Mental Health Diary` 2238; or
   references it) → withheld
2. Explicitly allowed (tagged `#creative` or a tag extending it) → exposed
3. Denied ancestor → withheld
4. Allowed ancestor → exposed
5. Otherwise → withheld

Rules 3 and 4 can both fire; 3 wins (chosen fail-closed, not specified by
Ethan — flag it if it bites).

Ancestor context is emitted for an exposed node **unless any ancestor is
denied**, in which case the node is returned orphaned and the wrapper says so.

Expected magnitudes, measured live — use these as regression checks:

| Set | Count |
|---|---|
| `#private` + descendants | 251 |
| `Mental Health Diary`, all four parts | 449 |
| Combined deny set | 523 |
| `Mental Health Diary`, parts 1–3 only (**wrong**) | 93 |

If the deny set comes out near 93 rather than 449, the recursive step over
referring nodes' descendants is missing and 356 diary nodes are exposed.

## Environment

- Graph: `Logseq-DB-Aurelius` (the other graph, `Logseq-MD-Desktop`, is the old
  markdown one — not the target).
- Real CLI: `/c/Users/Ethan/bin/logseq`, which is **itself a bash shim** to
  `C:/Users/Ethan/AppData/Local/Microsoft/WindowsApps/logseq.cmd`. **Both paths
  must be denied**, not just the first.
- Node v22.19.0 available.
- Workspace root for writes: the tag **`Claude's Workspace`**, db/id 182
  (formerly a page, converted to a tag by Ethan on 2026-08-23).
- Scale: 49,646 nodes, 1,948 pages.

## Verified technical facts you will need

Every item below was confirmed by running it against the live graph. Re-verify
cheaply if something looks wrong; do not assume.

**The scope predicate works.** `"memory"` unscoped returns 257 nodes; scoped
returns 1.

```
logseq query --graph Logseq-DB-Aurelius --timeout-ms 180000 \
  --query '[:find (count ?b) :in $ % :where
            [?b :block/title ?t] [(clojure.string/includes? ?t "memory")]
            (or-join [?b] (tags ?b ["creative"])
                          (and (parent ?a ?b) (tags ?a ["creative"])))]'
```

- `(parent ?ancestor ?descendant)` — transitive, shipped, argument order as
  shown.
- `(tags ?b ["creative"])` — takes a **vector** of tag titles, and honours
  `class-extends`, so declaring `#fiction extends #creative` gets subclass
  coverage free.

**Gotchas that cost time:**

- Ending `:in` with `%` makes the CLI append its own ruleset; you then cannot
  pass your own. `:in $ %` gets you the built-in rules — which is what you want.
- `:db/id` **cannot** be used as an attribute in `:where`. Bind entity ids
  through `:in` and `--inputs '[57452]'`.
- Default `--timeout-ms` is 10000 and is **far** too short for recursive
  `parent` queries over this graph. Use 180000.
- The db-worker sometimes fails with `server-start-failed: db-worker-node failed
  to publish health`. Wait a few seconds and retry; it is transient.

**Two escapes the redactor must handle:**

1. **Reverse-pull.** `{:block/_page […]}` from a correctly scoped node returns
   every sibling on its page. Demonstrated in ADR-0002.
2. **Link nodes.** A node with `:block/link` has an **empty title** and borrows
   its content from a target on another page. The shipped `tags` rule excludes
   them (`[(missing? $ ?b :block/link)]`), so a link node is never in scope *by
   tag* — good. But a link node that is a *descendant* of a seed **is** in scope
   via the `parent` branch, while its target may not be. **Redact link nodes by
   their target's db/id, not their own.** 481 of these exist.

## Build order

Each step ends with something checkable. Do not proceed past a failing check.

1. **Scope-set query.** One function: graph name in, set of db/ids out,
   implementing the full precedence in ADR-0004. Checks: the set contains 57452
   and its descendants; it excludes 57453 (`# Tasks`, an untagged sibling on the
   same journal page); and the deny set it subtracts totals 523, not 93.

2. **Redactor.** Walk an arbitrary parsed CLI result, drop any node whose
   `:db/id` is not in the scope set, and resolve link nodes to their target's
   id before deciding. Check: feed it the reverse-pull query from ADR-0002 and
   confirm the siblings vanish.

3. **Command allowlist + arg parsing.** Handle `query`, `search block`, `show`,
   `list *`. **Refuse everything else**, including anything that does not parse
   cleanly — `graph export` especially, which would hand over the whole
   database in one call. Check: `graph export` is refused; a malformed
   `--query` is refused rather than passed through.

4. **Predicate injection** for `query` only; the other subcommands are not
   Datalog and are handled by redaction alone. Force `:db/id` into every pull
   pattern so the redactor can always identify nodes. Check: an injected query
   returns the same ids as running the raw query and then redacting.

5. **Withholding notice.** stderr line: how many nodes were withheld, never
   which. Check: it appears on a query that filtered, and is absent on one that
   did not.

6. **Shim + hook.** Name the wrapper `logseq`, put its directory ahead of
   `/c/Users/Ethan/bin` on `PATH` via the `env` key in `.claude/settings.json`.
   Add a `PreToolUse` deny for both absolute paths above. Check: `logseq query
   …` in a Bash call is scoped, and an absolute-path call is denied.

## Invariants — violating any of these voids the design

- **Fail closed.** Anything unparsed, unrecognised, or unexpected is refused.
  A permissive fallback silently voids the entire boundary.
- **Redaction is not optional.** It is the defence against escapes nobody has
  enumerated yet. Do not drop it because predicate injection "already handles
  it" — ADR-0002 shows it does not.
- **Do not add Logseq's own MCP server to Claude Code's config.** It reaches
  the same data through a door this wrapper does not cover.
- **Never widen the allowlist to unblock yourself.** If a subcommand is needed,
  that is a conversation with Ethan, not a code change.
- This is a boundary for Claude Code only. `/v1/invoke` has no auth, so other
  local processes are unaffected. Do not describe it as machine-wide.

## Out of scope for this cycle

- The write rule (ADR-0003) — separate mechanism, build after reads work.
- A markdown mirror of the graph. Ethan wants one, for a different purpose
  (keeping a live local projection of a design-doc page next to a project). It
  is explicitly **not** part of the exposure boundary.

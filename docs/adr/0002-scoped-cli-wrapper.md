---
status: accepted
---

# Agent reads go through a `PATH`-shimmed wrapper around the Logseq CLI

Claude needs broad, fuzzy search over Ethan's creative work while never seeing
his personal content. We are interposing a wrapper on the `logseq` CLI: it is
named `logseq`, placed earlier on `PATH` than the real binary, and it scopes
every read before returning. A `PreToolUse` hook denies absolute-path calls to
the real binary.

## Why the CLI and not the HTTP API

There are three agent-facing doors (see
[research §7.7](../research/tag-scoped-graph-access.md)). Two are the Electron
API server's `/api` and `/mcp`, which are token-gated but offer only six coarse
tools and **no query language** — filtering there could only ever be post-hoc.
The third is the db-worker-node's `/v1/invoke`, which the CLI uses; it has no
auth at all, but it accepts arbitrary Datascript.

We chose the CLI door because it is the only one where the scope predicate can
be pushed *into* the query, so withheld nodes are never retrieved, materialised
or ranked. That was the stated ideal. The missing auth on that door does not
matter here, because the boundary is enforced on Claude's side of it.

## Why a `PATH` shim rather than interception

Three mechanisms were considered for routing Claude's calls:

- **Deny-and-redirect** (refuse `logseq`, tell Claude to use `logseq-claude`):
  costs a failed call every time and contradicts the CLI's own self-docs.
- **`PreToolUse` rewriting** of the command string via `updatedInput` (which
  does exist): requires textually rewriting shell. The token `logseq` appears
  inside `--query` values and quoted content; mis-parsing fails **open**.
- **`PATH` shim** — chosen. The shell resolves the name, so pipes, `$(…)`,
  subshells and `xargs` all work with no shell parsing anywhere. The CLI's
  self-documentation stays literally correct, and Claude needs to know nothing.

The shim's one bypass is invoking the real binary by absolute path. That is
what the `PreToolUse` deny covers. Shim does the work; hook catches the escape.

## Two lines of defence, not one

**A correctly scoped `:where` clause is not sufficient.** Verified: this query
binds only `#creative` nodes and still returns every block on the journal page,
including untagged siblings —

```clojure
[:find (pull ?p [:db/id {:block/_page [:db/id :block/title]}])
 :where (tags ?b ["creative"]) [?b :block/page ?p]]
```

`pull` traverses edges `:where` never constrained, and reverse-pulls
(`:block/_page`, `:block/_parent`) walk *outward* from a legitimately scoped
node into everything around it.

So the wrapper computes a **scope set** of db/ids once per invocation and uses
it twice: injected as a predicate for efficiency, and as a **redactor** over
the returned structure for completeness. Redaction is what makes this sound —
the list of escapes is open-ended, and redaction does not need to enumerate it.

## Consequences

- The wrapper must **refuse whatever it cannot fully parse**. Fail-closed is
  the entire security property; a permissive fallback voids this ADR.
- Filtering is **declared, not invisible** — the wrapper reports on stderr that
  it filtered and how many nodes it withheld, never which. Without this an
  agent reads an empty result as "this does not exist" and tells Ethan so. The
  count is a small information channel and worth it.
- This is a boundary **for Claude Code specifically**, enforced by the harness.
  It is not machine-wide: `/v1/invoke` remains unauthenticated, so any other
  local process can still read everything. Closing that requires forking
  Logseq, which we are not doing.
- If Logseq's own MCP server is ever added to Claude Code's config, it bypasses
  all of this. Do not add it.

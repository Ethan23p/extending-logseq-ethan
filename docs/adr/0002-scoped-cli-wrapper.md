---
status: proposed
---

# Agent reads are scoped by interposing on the Logseq CLI

Claude needs broad, fuzzy search over Ethan's creative work without pulling in
his personal content. Of the three agent-facing doors (see
[research §7.7](../research/tag-scoped-graph-access.md)), we scope the **CLI**
one: something sits between Claude's `logseq` invocation and the real binary,
computes what is in scope, and filters the result before returning it.

**Status is `proposed`, not accepted.** *That* we interpose on the CLI is
settled. *How* is an open fork — see "Where the interposition goes" below, and
[VIABILITY.md §2](../VIABILITY.md).

## Why the CLI and not the HTTP API

The other two doors are the Electron API server's `/api` and `/mcp`. Both are
token-gated, but they offer only six coarse tools and **no query language**, so
filtering there could only ever be post-hoc over whatever the tool decided to
return. The third door, the db-worker-node's `/v1/invoke`, is what the CLI
uses; it has no auth at all, but it accepts arbitrary Datascript.

The CLI door is the only one where the scope predicate can be pushed *into* the
query, so withheld nodes are never retrieved, materialised or ranked. It is
also the door Logseq's own agent skill tells agents to use, which makes it the
one Claude reaches for unprompted — the point of the exercise.

The missing auth on that door is a security property, and security is
deliberately deferred here ([VIABILITY.md](../VIABILITY.md)). It does not
affect this choice.

## Where the interposition goes — open

Two mechanisms survive. Both are ordinary uses of a documented facility, which
is the bar Ethan set; neither requires rewriting shell text.

**`LOGSEQ_CLI_BASE_URL` → filtering proxy.** The CLI takes its base URL from
this env var and, when set, skips server discovery entirely. Point it at a
local proxy that filters `/v1/invoke` traffic. Verified working — a proxy was
built and a query run through it. Nothing is renamed; the CLI behaves exactly
as documented; the filter sits at the protocol layer, so it covers every
invocation including absolute-path ones.

**`PATH` shim.** A wrapper named `logseq`, placed earlier on `PATH` than the
real binary. The shell resolves the name, so pipes, `$(…)`, subshells and
`xargs` all work with no shell parsing anywhere. The filter sits at the CLI
layer, where it sees subcommands and arguments rather than JSON-RPC.

The trade is roughly: the proxy is the more *typical* extension point and needs
no binary renaming, but it filters a lower-level protocol and has to understand
`thread-api` method payloads. The shim reads the user's actual intent —
`query` vs `search block` vs `graph export` — but wins by name resolution,
which is the more surprising arrangement to walk into cold.

An earlier version of this ADR chose the shim and did not consider the proxy at
all, on the reasoning that an agent can unset an env var. Under the
cooperative-guardrail posture that objection carries no weight, and the
comparison needs redoing. **Ethan decides this one.**

### Rejected outright

- **Deny-and-redirect** (refuse `logseq`, tell Claude to use `logseq-claude`):
  costs a failed call every time and contradicts the CLI's own self-docs. The
  opposite of path-of-least-resistance.
- **`PreToolUse` rewriting** of the command string via `updatedInput` (which
  does exist): requires textually rewriting shell. The token `logseq` appears
  inside `--query` values and quoted content. This is the string splicing Ethan
  ruled out, and it fails in the unsafe direction when it mis-parses.

## Two filters, not one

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

So scope is computed once per invocation and used twice: injected as a
predicate, and applied as **redaction** over the returned structure. The
predicate is the efficient path; redaction is the complete one, because it
drops anything out of scope without needing to know how it got there.

This is not defence-in-depth against an adversary — it is the only way to get a
correct result. The predicate alone returns nodes nobody asked for.

## Consequences

- Filtering is **declared, not silent** — the caller is told that filtering
  happened and how many nodes were withheld, never which. Without this an agent
  reads an empty result as "this does not exist" and tells Ethan so. This is
  Ethan's "semi-transparent" requirement, and it applies whichever mechanism
  wins.
- This scopes **Claude Code's** access specifically. `/v1/invoke` is
  unauthenticated, so any other local process still reads everything. That is
  accepted for now; see the deferred list in
  [VIABILITY.md](../VIABILITY.md).
- If Logseq's own MCP server is ever added to Claude Code's config, it reaches
  the same data through a door this does not cover. Do not add it.

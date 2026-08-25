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

The other two doors are the Electron API server's `/api` and `/mcp`, both
token-gated. `/mcp` exposes six fixed tools with no query language; `/api` is
far wider — `resolve-real-api-method` accepts any `logseq.<ns>.<method>` string,
so it reaches the renderer's whole exported API (research §7.5). Neither
accepts Datascript, so filtering there could only ever be post-hoc over
whatever the tool chose to return.

The CLI door is the one Logseq's own agent skill tells agents to use, which
makes it the one Claude reaches for unprompted — the point of the exercise. It
is also the only door where the policy can be compiled *into* a query at all,
though that turns out to help for only two of its four read commands (see
below).

The missing auth on that door is a security property, and security is
deliberately deferred here ([VIABILITY.md](../VIABILITY.md)). It does not
affect this choice.

## Where the interposition goes — open

Two mechanisms survive. Both are ordinary uses of a documented facility, which
is the bar Ethan set; neither requires rewriting shell text.

**`LOGSEQ_CLI_BASE_URL` → filtering proxy.** The CLI reads this env var into
`config.base_url` (`cli/lib/cli_config.ml:307`) and `Server_runtime.ensure_server`
**short-circuits on it**, skipping discovery entirely. Point it at a local proxy
that filters `/v1/invoke` traffic. Verified working — a proxy was built and a
query run through it.

**`PATH` shim.** A wrapper named `logseq`, placed earlier on `PATH` than the
real binary. The shell resolves the name, so pipes, `$(…)`, subshells and
`xargs` all work with no shell parsing anywhere.

### Both are scoped the same way

Neither mechanism is machine-wide unless you make it so. Set either through the
`env` key in `.claude/settings.json` and it applies to processes Claude Code
spawns and nothing else; Ethan's own terminal keeps discovering the real server
normally. The scoping comes from *where the setting lives*, not from which
mechanism is chosen.

Where they genuinely differ is what happens to an absolute-path call **inside**
Claude's session. `/c/Users/Ethan/bin/logseq query …` skips the `PATH` shim
entirely, because `PATH` only governs name resolution. It does **not** skip the
proxy: the env var travels with the process environment, so the real binary
reads it too and dials the proxy anyway. That is a real advantage for the
proxy, and it is the reason the deferred `PreToolUse` absolute-path deny exists
only in the shim's version of this design.

### The trade

The proxy filters JSON-RPC payloads, so it must understand `thread-api` method
shapes; the shim reads the user's actual intent — `query` vs `show` vs
`graph export` — because it sees subcommands and flags. Against that, winning
by name resolution is the more surprising arrangement for someone to walk into
cold.

Two operational costs of the proxy, found while writing this up, both worth
knowing before choosing:

1. **It has to be running.** Because `ensure_server` short-circuits on the env
   var, there is no fallback to discovery — if the proxy is down, every Logseq
   call in Claude's session fails rather than quietly going direct. That is the
   right failure direction, and it is free, but it is an uptime dependency the
   shim does not have.
2. **It has to do its own discovery.** The desktop app owns the real server
   (`owner-source electron`) and its port varies per session — 58944 in the
   sample captured in research §1.3. The proxy must locate the real base URL to
   forward to, replicating what the CLI would have done. The shim gets this
   free by delegating to the real CLI.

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

## Redaction primary, clause injection secondary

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

Worse, half the read surface has no query to constrain in the first place:
`show` calls `pull` directly and `list *` calls purpose-built `cli-list-*`
methods, neither of which takes a `:where`. See
[VIABILITY.md §3](../VIABILITY.md).

So scope is computed once per invocation as a **set of node ids**, and applied
as **redaction** over whatever comes back — which works identically for `q`,
`pull` and `cli-list-*`, since every result is nodes carrying `:db/id`.
**Clause injection** compiles the same policy into `:where` for the two
commands that accept one, so withheld nodes are never retrieved or ranked. It
is an optimisation on top, not a substitute.

This is not defence-in-depth against an adversary — it is the only way to get a
correct result. Clause injection alone returns nodes nobody asked for.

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

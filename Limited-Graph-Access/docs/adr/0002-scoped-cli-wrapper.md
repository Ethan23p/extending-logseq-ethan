---
status: accepted
---

# Agent reads are scoped by interposing on the Logseq CLI

Claude needs broad, fuzzy search over Ethan's creative work without pulling in
his personal content. Of the three agent-facing doors (see
[research §7.7](../research/tag-scoped-graph-access.md)), we scope the **CLI**
one: something sits between Claude's `logseq` invocation and the real binary,
computes what is in scope, and filters the result before returning it.

The mechanism is **`LOGSEQ_CLI_BASE_URL` pointed at a local filtering proxy**,
chosen by Ethan on 2026-08-25. The rejected alternatives are kept below because
an earlier revision of this ADR chose differently.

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

## Which server the proxy stands in front of

**Not the one in the app's API menu.** Logseq runs two independent HTTP
listeners inside the same Electron process, and conflating them would point the
proxy at the wrong door:

| | Electron API server | db-worker-node |
|---|---|---|
| URL | `http://127.0.0.1:12315`, plus `/mcp` | `http://127.0.0.1:<ephemeral>` |
| Port | default **12315**, settable via `:server/port` (`src/electron/electron/server.cljs:21`) | assigned per session |
| Auth | bearer token | **none** |
| Protocol | `logseq.<ns>.<method>` over `/api`; MCP over `/mcp` | `thread-api/*` over `/v1/invoke` |
| Used by | the API menu, MCP clients | **the `logseq` CLI** |

`LOGSEQ_CLI_BASE_URL` addresses the **second** one. Its port really does move:
research §1.3 captured 58944, and `logseq server list` on 2026-08-25 reported
**62041** for the same graph and the same app. That is why the proxy must do its
own discovery — the stable 12315 in the API menu belongs to a server the CLI
does not know exists (see `CLAUDE.md`, hard-won fact 7).

## Why `LOGSEQ_CLI_BASE_URL`

The CLI reads it into `config.base_url` (`cli/lib/cli_config.ml:307`) and
`Server_runtime.ensure_server` **short-circuits on it**, skipping discovery
entirely. Verified working — a proxy was built and a query run through it.

It is the intended extension point rather than a clever reuse of one, and it
beats the runner-up (a `PATH` shim named `logseq`, placed ahead of the real
binary) on two counts:

- **It catches absolute-path calls.** `/c/Users/Ethan/bin/logseq query …` walks
  straight past a `PATH` shim, since `PATH` governs only name resolution. The
  env var rides in the process environment, so the real binary reads it and
  dials the proxy anyway. This is why the shim's version of this design needed a
  `PreToolUse` deny on absolute paths and this one does not.
- **Nothing is renamed.** The CLI's own self-documentation stays literally
  correct and Claude needs to know nothing.

Neither mechanism is machine-wide unless made so. Set through the `env` key in
`.claude/settings.json`, it applies to processes Claude Code spawns and nothing
else; Ethan's own terminal keeps discovering the real server normally. The
scoping comes from *where the setting lives*, not from the mechanism.

### Accepted costs

1. **The proxy must be running.** Because `ensure_server` short-circuits, there
   is no fallback to discovery — if the proxy is down, every Logseq call in
   Claude's session fails rather than quietly going direct. The right failure
   direction, and free, but an uptime dependency. It needs an error message that
   says "the scoping proxy is not running" rather than looking like Logseq is
   broken. Lifecycle is settled in
   [ADR-0005](0005-proxy-lifecycle.md): a `PreToolUse` hook starts it on demand
   and it exits when idle.
2. **The proxy must discover the real base URL itself**, per the port table
   above, replicating what the CLI would have done.
3. **It filters JSON-RPC payloads, not subcommands.** It sees
   `thread-api/q` with Transit args, not `logseq query --query …`. Since scope
   is applied by redaction over node ids rather than by reading intent, this
   costs less than it would have under a design driven by clause injection.

### Rejected outright

- **Deny-and-redirect** (refuse `logseq`, tell Claude to use `logseq-claude`):
  costs a failed call every time and contradicts the CLI's own self-docs. The
  opposite of path-of-least-resistance. **This is also what a scoped MCP server
  would amount to** — an MCP server is a door Claude talks to *directly*, so it
  would sit alongside the CLI rather than behind it, leaving `logseq` in Bash
  unfiltered unless the CLI were separately blocked.
- **`PreToolUse` rewriting** of the command string via `updatedInput` (which
  does exist): requires textually rewriting shell. The token `logseq` appears
  inside `--query` values and quoted content. This is the string splicing Ethan
  ruled out, and it fails in the unsafe direction when it mis-parses.

## Redaction primary, clause injection secondary

> **Amended 2026-08-27 by
> [ADR-0008](0008-boundary-is-an-allowlist-partitioned-by-method.md).** The
> finding below is intact and was the right one; the ranking it concludes with is
> not. Redaction turned out to be incomplete in ways that cannot be fixed without
> a static analyser for someone else's query language, so clause injection moved
> onto the correctness path and redaction became a fail-closed backstop. The rest
> of this ADR stands as written.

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

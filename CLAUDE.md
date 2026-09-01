# Logseq-Tooling

Workspace for building Logseq extensions against the local DB graph.

This directory holds several independent efforts. Everything below this section
is workspace-wide: it applies to any work against the graph, not to one project.

## Projects

- **[Return-Filter/](Return-Filter/)** — gating what an agent sees of the graph
  by filtering the CLI's returns, leaving input unfettered. Read
  [Return-Filter/PLAN.md](Return-Filter/PLAN.md) first; its *Closed doors*
  section lists approaches already ruled out with reasons.

New Logseq work gets its own subdirectory. Do not add project files at the root.

## Graph

As of 2026-08-19, `logseq graph list` showed `Logseq-DB-Aurelius` as the
default target. Names drift (an older default, `Logseq-DB-Desktop-Epictetus`,
no longer exists) — re-run `logseq graph list` and confirm before acting on a
graph name.

## Hard-won facts

Each entry should be grounded with a validity check. Take these as suggestions until verified, fresh.

1. **`logseq upsert block --update-properties` silently drops the ref if a
   node-type property shares the call with any other property.** The value
   still gets stored, and `logseq show` renders the write as completely
   correct — only a `:block/refs` query reveals that the link never formed.
   *Verify:* on a scratch graph, write a node property alone vs. bundled with
   another property in one call, then run
   `logseq --graph scratch query --query "[:find ?b :where [?b :block/refs <target-id>]]"`
   for each. If the bundled write comes back empty, the bug is still live —
   set node properties one per call.

2. **`--help` documents claims, not behavior.** `upsert property --help`
   lists only `default|number|date|checkbox|url` for `--type`, but
   `--type node` works anyway and creates a genuine node-typed property with
   real `:block/refs`.
   *Verify:* don't treat an option's absence from `--help` as proof it's
   unsupported. Try it against a scratch graph (`logseq graph create --graph
   scratch`, free and disposable) before believing a limitation.

3. **A nested Agent SDK call made from inside a host Claude Code session can
   silently authenticate as the host instead of failing loudly.** The host
   exports `ANTHROPIC_BASE_URL` and `CLAUDE_CODE_*`/`CLAUDE_AGENT_*` vars that
   a spawned child inherits; unscrubbed, the child just exits 1 with no
   diagnostic.
   *Verify:* if a spawned SDK child exits 1 with no output, `console.log`
   the relevant env vars before assuming a code bug — and debug by printing
   the whole SDK message stream, not just the exit code, since that's where
   this failure actually showed up last time.

4. **Recursive `parent` queries blow the default 10s timeout on a real graph.**
   A `(parent ?a ?b)` join over ~50k nodes needs `--timeout-ms 180000`. The
   failure is a bare `Failure(request timeout)` that reads like a broken query
   rather than a slow one.
   *Verify:* re-run the same query with a long timeout before debugging its
   logic. Related: `server-start-failed: db-worker-node failed to publish
   health` is transient — wait a few seconds and retry, do not go hunting.

5. **`:db/id` cannot appear as an attribute in a `:where` clause.** `[?p :db/id
   2238]` is rejected outright. Bind entity ids through `:in` and `--inputs`
   instead: `--query '[... :in $ ?p :where [?p :block/title]]' --inputs
   '[2238]'`.
   *Verify:* the CLI says so explicitly in the error, which is easy to miss
   while assuming the query shape is wrong.

6. **A correctly scoped `:where` clause does not bound what `pull` returns.**
   Reverse-pulls (`:block/_page`, `:block/_parent`) walk outward from a scoped
   node into everything around it. Any filtering design that constrains only
   `:where` is unsound.
   *Verify:* `[:find (pull ?p [:db/id {:block/_page [:db/id :block/title]}])
   :where (tags ?b ["creative"]) [?b :block/page ?p]]` — it returns untagged
   siblings.

7. **`logseq skill show` describes the CLI, and the CLI does not know the
   Electron API server exists.** Reading the self-docs thoroughly will not
   reveal `127.0.0.1:12315`, its `/api` and `/mcp` routes, or its bearer-token
   auth. There are three independent agent-facing doors, not one.
   *Verify:* `src/electron/electron/server.cljs` in the Logseq source, and the
   "API" menu in the desktop app. See docs/research/tag-scoped-graph-access.md §7.

   **Corollary — two servers, two ports, easily conflated.** The API menu's
   `12315` is the Electron server (default from `server.cljs:21`, settable via
   `:server/port`). The CLI talks to the db-worker-node server on a *per-session*
   port. `LOGSEQ_CLI_BASE_URL` addresses the latter.
   *Verify:* `logseq server list` — it prints the db-worker's current port.
   Observed 58944 on 2026-08-23 and 62041 on 2026-08-25, same graph, same app.

8. **Parallel CLI use is safe but not faster.** Four concurrent recursive
   queries returned identical correct results with no errors; they took 7.8s
   against 2.6s for one, because the db-worker is single-threaded and reads
   queue rather than overlap. Only `write-methods` take a file lock.
   *Verify:* run the same query four times with `&` and `wait`; all four should
   return the same count. If one fails, something changed in the worker.

9. **Graph counts drift fast enough to break exact regression checks.** Every
   deny-set figure moved within two days of ordinary journaling (523 → 565).
   *Verify:* re-measure before trusting any count in the docs; prefer ratio
   checks (parts 1–3 vs all four differ ~5×) over absolute numbers.

10. **Recursive `parent` rules are ~10x slower than doing the closure yourself.**
    Pulling all 48,187 `:block/parent` edges flat takes 0.26s of query time and
    653KB; the transitive closure over them runs in 64ms of JS. The equivalent
    recursive-rule queries take ~2.6s each. Results were identical (allow 142,
    deny 565).
    *Verify:* `[:find ?c ?p :where [?c :block/parent ?p]]` against the recursive
    version, and compare both counts — they must match, or Logseq's rule
    semantics have changed.

11. **`revision` in `logseq server list` is the app build, not the data.**
    `b09316a` is a commit in the Logseq source tree dated 2026-07-12. Useless
    for cache invalidation; use `[:find (max ?t) :where [?b :block/updated-at ?t]]`
    instead, comparing for **inequality** since a deletion can lower the max.
    *Verify:* `git cat-file -t <revision>` in the logseq-source repo.

12. **`logseq` on this machine resolves through Return-Filter, and PATH is not
   the only channel that decides that.** `~/bin/logseq` (Git Bash) and
   `~/bin/logseq.cmd` (PowerShell/cmd) both forward into it; the real CLI
   underneath is `Logseq.exe` running `logseq-cli.js`. Return-Filter withholds
   excluded and not-included nodes from what comes back, and establishes a
   boundary around where Claude may write. A shell **alias or function
   outranks PATH entirely** — one sat in `.bashrc` for months and silently
   defeated the filter in Git Bash while PowerShell worked fine.
   *Verify:* `type -a logseq` in an interactive shell — **not** `which`, which
   is an external program and cannot see aliases. If reads come back whole in
   one shell but withheld in another, suspect this first.

13. **`thread-api/pull` results are expanded server-side past your selector.**
   `with-parent` (`deps/db/.../common/initial_data.cljs:61-77`) unconditionally
   adds `:block/parent` and re-pulls every `:block/refs` target with a full
   `[*]` selector after your pattern is honoured. Constraining the request can
   never bound what a pull returns; anything filtering pulls must filter the
   *result*.
   *Verify:* pull a node with a minimal selector like `[:block/title]` and
   check the response for expanded refs maps you never asked for.

14. **`apply-outliner-ops` hides a raw-transact escape hatch, and is not in the
   server's `write-methods` set.** The op vocabulary
   (`deps/outliner/.../op.cljs:285-400`) includes a `:transact` op taking raw
   tx-data and a `:batch-import-edn` op; any write gate admitting the method
   must deny those ops by name. Separately, `write-methods` in
   `db_worker_node.cljs:228-236` covers the file lock only — it is not the
   write surface, and `apply-outliner-ops` (the CLI's only write path) is
   absent from it.
   *Verify:* read the op registry in `op.cljs` and the `write-methods` set;
   neither is documented in `--help` or `skill show`.

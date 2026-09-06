# Logseq-Tooling

Workspace for building Logseq extensions against the local DB graph.

This directory holds several independent efforts. Everything below this section
is workspace-wide: it applies to any work against the graph, not to one project.

## Projects

- **[Bounded-Graph-Access/](Bounded-Graph-Access/)** — bounding what an agent
  sees of the graph by filtering the CLI's returns, leaving input unfettered.
  Read [Bounded-Graph-Access/PLAN.md](Bounded-Graph-Access/PLAN.md) first; its
  *Closed doors* section lists approaches already ruled out with reasons.
  This directory is the **source**, not the running copy: the machine runs a
  sparse clone parked elsewhere, so editing here changes nothing until that
  clone pulls. See fact 16 for where it lives and how to tell if it is stale.
  The one-command bootstrap that creates such a clone on a new machine lives in
  the plugin marketplace repo at `ethans-plugins_Claude-Code/bounded-graph-access/`.

New Logseq work gets its own subdirectory. Do not add project files at the root.

## Graph

As of 2026-08-30, `logseq graph list` shows `Logseq-DB-Aurelius` and
`Logseq-MD-Desktop`. Names drift (an older default,
`Logseq-DB-Desktop-Epictetus`, no longer exists) — re-run `logseq graph list`
and confirm before acting on a graph name.

Scratch graphs are free and disposable: `logseq graph create --graph scratch`,
`logseq graph remove --graph scratch`. Test destructive or uncertain behaviour
there, not on Aurelius.

The Logseq source is checked out at `../logseq-source`. Several facts below
cite it by file and line; those citations are checkable locally.

## Reference

- `research/logseq-cli-data-shape.md` — what queries return, how to bound it,
  and what can and cannot be scoped. Supersedes the loose notes that used to
  live in this file about output shape.

## Hard-won facts

Each entry is grounded with a validity check. A `[verified <date>]` mark means
the entry was re-run against the live graph, the source checkout, or the live
install on that date. Treat anything unmarked as a claim awaiting re-proof.

1. **A node-type property write silently drops the ref when bundled with any
   other property in the same call.** [verified 2026-08-30] The value still
   gets stored — identically, in both cases — and `logseq show` renders the
   write as correct. Only a `:block/refs` query reveals the link never formed.
   **Set node properties one per call.**
   *Verify:* on a scratch graph, create a `--type node` property and a plain
   one, then write to two pages — one with the node property alone, one with
   both bundled. `[:find [?t ...] :where [?b :block/refs <target-id>] [?b
   :block/title ?t]]` returns only the solo page, while pulling both pages
   shows the same `{:db/id <target>}` value stored on each. Re-measured with
   `upsert page --update-properties`; the same trap is expected on
   `upsert block` (that is where it was first hit).

2. **`--help` documents claims, not behavior.** [verified 2026-08-30]
   `upsert property --help` lists only `default|number|date|checkbox|url` for
   `--type`, but `--type node` works and produces a genuine node-typed
   property — pulling it back shows `:logseq.property/type :node`.
   *Verify:* don't treat an option's absence from `--help` as proof it's
   unsupported. Try it on a scratch graph before believing a limitation.

3. **[not Logseq-specific]** A nested Agent SDK call made from inside a host Claude Code session can
   silently authenticate as the host instead of failing loudly.** The host
   exports `ANTHROPIC_BASE_URL` and `CLAUDE_CODE_*`/`CLAUDE_AGENT_*` vars that
   a spawned child inherits; unscrubbed, the child just exits 1 with no
   diagnostic.
   *Verify:* if a spawned SDK child exits 1 with no output, `console.log`
   the relevant env vars before assuming a code bug — and debug by printing
   the whole SDK message stream, not just the exit code, since that's where
   this failure actually showed up last time.

4. **Logseq's built-in rules ARE available — but only if `%` is the LAST
   element of `:in`.** [verified 2026-08-30] The CLI appends
   `rules/db-query-dsl-rules` on exactly this condition:
   `(= '% (last (:in query-map)))` in
   `../logseq-source/src/main/logseq/cli/command/query.cljs:333-334`.
   Position is everything, and the failure is misleading:
   - `:in $ ?root %` → works, no rules passed by you:
     `--query '[:find [?t ...] :in $ ?root % :where (parent ?root ?b) [?b :block/title ?t]]' --inputs '[58429]'`
   - `:in $ % ?root` → `Failure(Too few inputs passed, expected: [$ % ?root])`,
     which reads like a rules problem but is a *placement* problem.

   With `%` last you get the whole DSL vocabulary free: `parent`, `tags`,
   `page`, `page-ref`, `has-ref`, `self-ref`, `alias`, `block-content`,
   `property` (and its ref-/scalar- variants), `task`, `priority`, `between`,
   `class-extends`. Full list: `grep -oE '^\s+:[a-z][a-z0-9-]*$'` over
   `../logseq-source/deps/db/src/logseq/db/frontend/rules.cljc`.
   You may still pass your own rules positionally instead; both work.

   *History:* this entry once said rules work, was "corrected" to say they
   don't, and is now back — the correction was made by testing `%` in the
   wrong position. Check placement before concluding a rule is unavailable.
   *Also:* the 10s default timeout is not enough for anything recursive or
   graph-wide; 60000–180000 is routine, and a bare `Failure(request timeout)`
   reads like a broken query when it is merely a slow one. Re-run long before
   debugging logic. `server-start-failed: db-worker-node failed to publish
   health` is transient — wait a few seconds and retry.

5. **`:db/id` cannot appear as an attribute in a `:where` clause.** [verified
   2026-08-30] `[?p :db/id 182]` is rejected outright: *":db/id cannot be used
   as a datom attribute in :where clauses. Bind entity ids through :in and
   --inputs."* The CLI says so explicitly, which is easy to miss while
   assuming the query shape is wrong.
   *Corollary:* the restriction is about the **attribute** position only. A
   literal entity id in **value** position is fine — `[?b :block/parent 58429]`
   works. Still prefer binding through `:in` for anything reusable.

6. **A correctly scoped `:where` clause does not bound what `pull` returns.**
   [verified 2026-08-30] Reverse-pulls (`:block/_page`, `:block/_parent`) walk
   outward from a scoped node into everything around it. Any filtering design
   that constrains only `:where` is unsound.
   *Verify:* `[:find (pull ?p [:block/title {:block/_page [:block/title]}]) .
   :where [?b :block/title "<some block>"] [?b :block/page ?p]]` — the `:where`
   matches exactly one block, and the pull returns every block on its page.
   Observed doing precisely that against a fixture on `[[Claude's Workspace]]`.
   (The original `(tags ?b ["creative"])` form of this check works too, given
   `%` last in `:in` — see 4.)

15. **`cli.edn` supports `custom-queries`, and they are first-class.**
   [verified 2026-08-30] `{:custom-queries {"name" {:doc … :inputs [{:name "x"}]
   :query [...]}}}` at `<root-dir>/cli.edn`, or anywhere via `--config <path>`
   (which is how to try one without touching `~/logseq`). They appear in
   `logseq query list` marked `source: custom`, run via `query --name`, and get
   the same `%`-last rule injection as ad-hoc queries.
   **`?now-ms` is auto-appended for built-in queries only.** A *custom* query
   declaring `?now-ms` is not given one — it fails with `Too few inputs passed,
   expected: [$ ?days ?now-ms], got: 2`. Take an explicit epoch cutoff as an
   input instead of trying to use the CLI's clock.
   *Verify:* write a two-entry cli.edn to a temp path, then
   `logseq query list --config <path>` and check for the `custom` rows.

7. **`logseq skill show` describes the CLI, and the CLI does not know the
   Electron API server exists.** Reading the self-docs thoroughly will not
   reveal `127.0.0.1:12315`, its `/api` and `/mcp` routes, or its bearer-token
   auth. There are three independent agent-facing doors, not one.
   *Verify:* [verified 2026-08-30] `curl -s -o /dev/null -w "%{http_code}"
   http://127.0.0.1:12315/api` returns `401` while the app is running — the
   server is there and wants a bearer token. Also the "API" menu in the
   desktop app.

   **Corollary — two servers, two ports, easily conflated.** [verified
   2026-08-30] The API menu's `12315` is the Electron server — confirmed at
   `../logseq-source/src/electron/electron/server.cljs:21`,
   `(defn get-port [] (or (cfgs/get-item :server/port) 12315))`. The CLI talks
   to the db-worker-node server on a *per-session* port; `LOGSEQ_CLI_BASE_URL`
   addresses the latter.
   *Verify:* `logseq server list` prints the db-worker's current port.
   Observed 58944 (2026-08-23), 62041 (2026-08-25), 55857 (2026-08-30) — same
   graph, same app. Never hardcode it.

8. **Parallel CLI use is safe but not faster.** [verified 2026-08-30] Reads
   queue in the single-threaded db-worker rather than overlapping. Four
   concurrent copies of the same query took 1.33s against 0.50s for one, with
   no errors. Only `write-methods` take a file lock (see 14).
   *Verify:* time one query, then four concurrently; expect roughly linear
   growth and identical results. If one *fails*, something changed in the worker.

9. **Graph counts drift fast enough to break exact regression checks.**
   Ordinary journaling moves any figure within days. Never assert an absolute
   count in a test or a doc; prefer ratios, or re-measure at point of use.
   *Verify:* re-run any count quoted anywhere in this repo before relying on it.
   This entry is the reason no other entry quotes a graph count as a constant.

10. **Recursive rules are meaningfully slower than dumping the edges and doing
    the closure yourself.** Pulling all `:block/parent` edges flat is a single
    cheap scan; the transitive closure over them runs in tens of ms of JS.
    An equivalent recursive-rule query costs multiples of that, and the gap
    widens with subtree size. Use rules for clarity and one-offs; dump the flat
    edge list inside a loop.
    *Verify:* time `[:find (count ?c) . :where [?c :block/parent ?p]]` against
    the recursive form over the same root and compare — both the timings and
    the resulting sets. Measured 0.86s vs 1.87s on 2026-08-30 for a small
    subtree; do not carry a fixed multiplier around, measure for your shape.

11. **`revision` in `logseq server list` is the app build, not the data.**
    [verified 2026-08-30] `b09316a` is a commit in the Logseq source tree
    (`b09316abd7`, 2026-07-12, "fix: preserve file timestamps during import"),
    and `logseq --version` reports the same revision with a 2026-07-13 build
    time. Useless for cache invalidation; use
    `[:find (max ?t) . :where [?b :block/updated-at ?t]]` instead, comparing
    for **inequality** since a deletion can lower the max.
    *Verify:* `git cat-file -t <revision>` in `../logseq-source`.

12. **`logseq` on this machine resolves through Bounded-Graph-Access, and PATH is not
   the only channel that decides that.** `~/bin/logseq` (Git Bash) and
   `~/bin/logseq.cmd` (PowerShell/cmd) both forward into it; the real CLI
   underneath is `Logseq.exe` running `logseq-cli.js`. Bounded-Graph-Access withholds
   excluded and not-included nodes from what comes back, and establishes a
   boundary around where Claude may write. A shell **alias or function
   outranks PATH entirely** — one sat in `.bashrc` for months and silently
   defeated the filter in Git Bash while PowerShell worked fine.
   *Verify:* `type -a logseq` in an interactive shell — **not** `which`, which
   is an external program and cannot see aliases. If reads come back whole in
   one shell but withheld in another, suspect this first.
   *Where it points:* see 16.

16. **The live Bounded-Graph-Access install is a sparse clone at `E:\Hume
   General\Bounded-Graph-Access-Logseq`, and it can serve stale code while
   `git status` says it is up to date.** [verified 2026-09-06] The clone is
   `Ethan23p/extending-logseq-ethan` filtered to `Bounded-Graph-Access/*`
   (`blob:none`, non-cone). Both entry points and the Claude Code guard hook
   name absolute paths *inside* that clone — `~/bin/logseq` and
   `~/bin/logseq.cmd` `exec node …/src/main.js`, and `~/.claude/settings.json`
   runs `…/hooks/guard-logseq.js`. Nothing is copied out. **So upgrading is
   `git pull` and nothing else; there is no reinstall step**, and equally,
   whatever that clone currently has checked out is what the machine runs.

   The trap is that a stale checkout looks healthy. Found on 2026-09-06 parked
   on branch `worktree-bounded-graph-access-rename`, six commits behind `main`
   — and `git status` reported *"up to date with
   'origin/worktree-bounded-graph-access-rename'"*, which is true and reads
   like a clean bill of health. Neither stamp helps: the commit in
   `~/bin/logseq`'s header comment and `BGA_COMMIT` in `.install-state` record
   the commit at *install* time and are never rewritten by a pull, so a
   correct, current install carries a stale-looking stamp and a stale install
   carries a plausible one. Only the branch comparison is load-bearing.
   *Verify:* compare against the remote rather than reading status —

   ```bash
   D="E:/Hume General/Bounded-Graph-Access-Logseq"
   git -C "$D" rev-parse --abbrev-ref HEAD          # expect: main
   git -C "$D" fetch -q origin main
   git -C "$D" rev-list --count HEAD..origin/main   # expect: 0
   ```

   A non-zero count means the machine is running old code no matter what
   `git status` says. `node --test test/boundary.test.js test/guard.test.js`
   in the clone confirms the pulled code is sound; it needs no graph.
   The same check, but reading the live path out of the shim instead of
   assuming it, is `bounded-graph-access/bootstrap.sh --check` in the
   `ethans-plugins_Claude-Code` repo.

13. **`thread-api/pull` results are expanded server-side past your selector —
   but this is the *pull* path only, not the query path.** [verified
   2026-08-30] `with-parent`
   (`../logseq-source/deps/db/src/logseq/db/common/initial_data.cljs:65-77`)
   unconditionally adds `:block/parent` and hands off to `with-block-refs`
   (:61-63), which re-pulls every `:block/refs` target with a literal `'[*]`
   selector after your pattern is honoured. `logseq show` inherits this: it
   returns fully expanded ref maps even at `--level 1`.
   **Important scope correction:** `(pull …)` *inside* `logseq query` is
   honoured exactly — ask for `[:block/title]` and you get one key, with refs
   left as bare `{:db/id N}` stubs. So "constraining the request can never
   bound a pull" is true of `show`/`thread-api/pull` and false of `query`.
   If you want shape control, go through `query`. See
   `research/logseq-cli-data-shape.md` §4.
   *Verify:* pull via `query` with `[:block/title]` (one key returned), then
   `logseq show --page <p> --level 1 -o json` (nested full maps under
   `linked-references[].block/refs`).

14. **`apply-outliner-ops` hides a raw-transact escape hatch, and is not in the
   server's `write-methods` set.** [verified 2026-08-30] The op vocabulary
   (`../logseq-source/deps/outliner/src/logseq/outliner/op.cljs`, schema at
   :108/:114, registry at :367/:370) includes a `:transact` op taking raw
   tx-data and a `:batch-import-edn` op. Anything gating writes by method name
   must also deny those ops by name, or it gates nothing.
   Separately, `write-methods`
   (`../logseq-source/src/main/frontend/worker/db_worker_node.cljs:228-236`) is
   **only** the file-lock set — its sole use is `assert-lock-owner!` at :365.
   It contains eight `:thread-api/*` methods and *not* `apply-outliner-ops`,
   which is the CLI's write path. Do not mistake it for a write surface.
   *Verify:* read the two source spans above. Neither is documented in
   `--help` or `skill show`.

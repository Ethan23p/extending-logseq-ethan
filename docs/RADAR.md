# On the radar

Known rough edges and open questions, written down so the next session does not
have to rediscover them. Nothing here is blocking v0.1 — the proxy works and is
tested. This is the list of what "neat package" would mean.

Ordered by what most constrains the next iteration, not by size.

---

## 1. Policy is centralized but not configurable

`src/config.js` holds every tunable value in one place, which was the v0.1 goal.
It is still a *source file*: changing the policy means editing JavaScript, and
the proxy reads it once at startup, so a change needs the process killed.

Ethan has flagged wanting this configurable three times, in three different
contexts (allow tags, the workspace root, the graph name). Treat it as the
single most-requested change.

What it probably wants:

- A config **file** (EDN would match Logseq's own `cli.edn`; JSON is less
  pleasant to hand-edit but needs no reader).
- Reloaded when its mtime moves, on the same probe that already revalidates the
  scope set — the machinery for "cheap check, recompute on change" exists in
  `proxy.js:currentScope`, so this is mostly reuse.
- A way to see the *effective* policy — `/scope-health` reports a size, not
  which tags produced it. "Why is this node not visible?" is currently answered
  by reading code.

**Size:** small-to-medium. The reload path is the interesting part; the file
format is a coin flip.

---

## 2. Page vs. block is unmodelled

Ethan's framing: *"page = block, except when it doesn't"*. We never declared
whether `Claude's Workspace` is a parent page, a tag, or something that is both,
and the code quietly handles both by accident — `workspaceClosure` matches nodes
*titled* the root **and** nodes *tagged* with it, then closes over descendants.
That is why v0.1 works, and it is not a model.

Concrete places the gap shows:

- **`create-page` is refused unconditionally** (ADR-0003). Not because creating
  pages is dangerous, but because the op carries no parent, so there is nothing
  to check the write against. Everything an agent writes therefore lands as
  blocks under one node. Fine while the workspace is small; annoying later.
- `:block/page` vs `:block/parent` are different edges and only the second is in
  the closure. A node whose *page* is in scope but whose *parent* chain is not
  has never been reasoned about.
- Journals are pages too, and the deny policy leans on descendant closure.

**This is the one that most wants a research pass before code.** Getting the
model right likely changes ADR-0003 and possibly ADR-0004.

---

## 3. Concurrent sessions share one notice file

The proxy is a singleton on a fixed port — deliberately, so sessions share the
computed scope set. But the withheld-count handoff is a single file at a fixed
path (`config.noticePath`), written by the proxy and consumed by whichever
`PostToolUse` hook reads it first.

Two Claude sessions querying at once will cross-talk: session A's withholding
can be reported into session B's transcript, or consumed by it and never shown
to A. Neither leaks content — the notice carries counts, never identities — so
this is a correctness-of-reporting bug, not an exposure one.

Fix is probably to key the notice by the session id the hook already receives on
stdin, and have the proxy accept it as a request header.

**Size:** small, once someone decides where the session id comes from.

---

## 4. The package is not installable

No README, no `bin` entry in `package.json`, `private: true`, absolute paths
hardcoded into the settings snippet in [INSTALL.md](INSTALL.md). Fine for one
machine; it is the reason wiring it up is a copy-paste-and-edit ritual rather
than a command.

If this ever wants to be handed to someone else, or to survive moving the repo:

- A `bin` entry so the hooks can be `logseq-scope-hook pre` rather than
  `node "E:/long/absolute/path.js"`.
- A `README.md` — right now the entry point is `CLAUDE.md`, which is written for
  agents, not people.
- Resolve paths relative to the repo rather than to the settings file.

**Size:** small, mechanical, worth doing right before any hand-off.

---

## 5. Observability is thin

`/scope-health` reports `scopeSize` and `baseUrl`. That is enough to answer "is
it up" and nothing else. Absent:

- Which policy produced this scope set.
- What was refused and why (a 403 tells the agent, but leaves no trace for
  Ethan).
- Timing. We know the scope computation is ~600ms from a one-off measurement,
  not from anything the running proxy reports.

Relevant because the failure mode we actually hit during the build — a redacted
read surfacing as `target-not-found` — was diagnosable only by reasoning about
the code. A "this call returned 0 rows, 3 withheld, policy X" trace would have
made it immediate.

---

## 6. Deferred by design, listed so they are not rediscovered as bugs

- **Clause injection is not implemented.** Reads run unfiltered upstream and are
  redacted on the way back. Correct, and fast enough. It is an optimization
  ([ADR-0006](adr/0006-closure-computed-outside-datalog.md) territory), not a
  missing feature.
- **One graph per proxy.** The db-worker binds to one graph; a call for another
  gets an explicit 403. Ethan has confirmed this is fine.
- **No adversarial hardening.** Guardrail, not sandbox — the standing posture.
  The proxy is trivially bypassed by unsetting one environment variable, and
  that is the intended design, not an oversight.
- **`refusedMethods` was assembled by observation**, not from a spec. A Logseq
  update could add a bulk method that is not on the list. There is no mechanism
  that would notice.
- **Windows-shaped discovery.** `upstream.js` reads `~/logseq/server-list`
  directly rather than shelling out to the CLI, because Node cannot spawn the
  bash-script shim on Windows (CLAUDE.md fact 12). Portable in principle,
  untested elsewhere.

---

## 7. Test coverage gaps

49 tests pass, but:

- The parity and integration suites **skip themselves** if the graph is
  unreachable, printing to stderr. A green run that tested nothing looks almost
  identical to a green run that tested everything. (This was a real bug once
  already — see the comment in `test/parity.test.js`.)
- No CI, so nobody is running these except by hand.
- The write gate's end-to-end verification used a scratch graph that has since
  been deleted. Re-running it means re-creating the fixture by hand. Worth a
  script if writes get touched again.

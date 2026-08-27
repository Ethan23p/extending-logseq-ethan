# On the radar

Known rough edges and open questions, written down so the next session does not
have to rediscover them. Ordered by what most constrains the next iteration.
Section numbers are stable — MODEL.md and the ADRs cite them — so a resolved
section is marked **closed** rather than deleted.

The open sections are gathered and grouped in
[v0.3/SCOPE.md](v0.3/SCOPE.md); this file stays the per-defect record.

**Status 2026-08-27:** the [v0.2 model](v0.2/MODEL.md) is agreed, the ADRs were
reworked to match (0007 policy, 0008 boundary), and the code has followed in the
agreed order — allowlist flip (§12), scope surgery, redaction rewrite (§1),
write gate (§2), clause injection (§9). Suite at 98 tests from 49, and the whole
thing was driven end to end against the live graph — which is how §2d and §14
were found. **v0.2 is complete**; what remains is gathered in
[v0.3/SCOPE.md](v0.3/SCOPE.md).

The v0.1 caveat is retired. Reads fail closed *and* are constrained before they
run, so the two patterns now do the jobs ADR-0008 assigned them: injection makes
the answer right, redaction catches what injection could not express. The visible
change is that ordinary browsing came back — `[:find ?t …]`, which post-filtering
alone had to drop entirely, returns in-scope titles again.

---

## 1. Redaction holes in `analyseFind` — **closed 2026-08-27**

Four holes (1a value columns unchecked, 1b non-tuple find specs bypassed, 1c
ref-valued columns not treated as entities, 1d a pull map carrying no `:db/id`
never dropped) sharing one root cause: the analysis reasoned about the projected
column when what determines inclusion is the entity bound in `:where`, and every
error leaked rather than over-redacting.

Closed by rewriting `redact.js` around ADR-0008's fail-closed rule: a column that
cannot be *proven* safe drops its row. What makes that usable rather than
crippling is **provenance tracking** — `[?e :block/title ?t]` records that `?t`
came from `?e`, and function bindings carry the dependency forward — so a value
column is safe exactly when every entity it derives from is also projected in the
same row, where it gets its own membership check. That keeps the everyday
`[:find ?b ?title …]` working and still drops `[:find ?title …]`, which is the
discrimination 1a needed. `:in` variables are treated as caller-supplied
constants, without which any query taking a search term would fail closed.

**A fifth hole, found while rewriting, and a different kind.** For a collection
find spec — `[:find [(pull ?e …) ...]]`, which is what *every* CLI `search` and
`list` sends — v0.1 pushed the `DROP` sentinel into the result array, and the
transit writer then threw `Cannot write Symbol`. Not a leak: a hard 500 on any
search touching a single excluded node. It survived because no test modelled a
collection spec, which is also how 1b survived.

Injection remains owed (§9) and would demote this to a genuine backstop. It is no
longer load-bearing for correctness.

## 2. The write gate mis-read the ops it knew and missed half of them — **closed 2026-08-27**

Ordinary CLI use produces **eight** ops. `TARGETED_OPS` named four, and got two
of those wrong:

- **2a. `move-blocks` checked the destination but not the sources** — an agent
  could lift any node in the graph into the workspace, and then read it, since
  the workspace is an inclusion seed. Arg 0 is the source list, arg 1 the
  destination.
- **2b. `save-block` was refused unconditionally** — `collectUuids` never read a
  transit map, and arg 0 is `{:block/uuid …, :block/title …}`, not a uuid. The
  agent could create a block in its workspace and never revise it.
- **2c. Three ops were absent and therefore refused**, one of them mattering a
  great deal for UX: `batch-set-property` and `batch-remove-property` carry every
  property write, **including tagging** (`--update-tags` compiles to
  `batch-set-property` on `:block/tags`). Claude could not tag its own work.
  `delete-page` is the third and is shaped unlike the others — a **bare uuid**
  where every other op carries a list.

All of it was one mistake: a one-index-per-op table applied to ops whose shapes
differ, assembled by observation, with no signal when it was wrong rather than
merely incomplete.

Closed by `test/fixtures/outliner-ops.json` (one real payload per op, with the
command that produced it) and then `OP_TARGETS`, whose values are *lists* of
argument positions and whose `collectUuids` reads scalars, lists and maps —
because the ops genuinely differ and pretending otherwise is what caused this.
A `REFUSED_OPS` table now names `create-page`, `:transact` and
`:batch-import-edn` with a reason each, so the two escape hatches (§13) are
refused by decision rather than by unrecognised-op accident.

The tests replay the captured transit bytes rather than synthetic ops — each
admitted op asserted in both directions, plus the two discriminating cases
(a `move-blocks` source outside a permitted destination; a uuid nested in a
map). `test/writes.test.js` went 8 → 29 tests, and had no `save-block` test at
all before, which is how 2b survived.

**2d, found by running real writes through the proxy afterwards.** The suite was
green and every list-shaped op — `delete-blocks`, both batch-property ops, and
`move-blocks`' sources — was refused live with "could not be resolved to a
node". `uuidString` ended in a `toString()` sniff, and
`Array.prototype.toString` joins its elements, so a one-element list of uuids
*stringifies to a valid uuid*: the gate carried the **list** forward as the uuid
and handed it to the graph, which matched nothing. `insert-blocks` worked only
because its target is a bare uuid.

The reason 28 tests could not see it is worth more than the fix. The test
resolver was a stand-in that stringified its argument the same lenient way, so
list and uuid were indistinguishable to it — **the double was more permissive
than the dependency it stood for**, and the fixtures' realism stopped at the
payload boundary. `uuidString` now type-checks instead of sniffing, `collectUuids`
normalises to a transit UUID, and every test resolver asserts `transit.isUUID`
before answering, so a value the graph could never match cannot pass as one here.
Verified live afterwards: all eight ops, both directions, against the real graph.

One consequence accepted rather than fixed: **`create-page` also creates tags**
(`["creative", {:class? true}]`). Refusing it means Claude can apply an existing
tag but not create one. Consistent with ADR-0003 — a tag is a node outside the
workspace — but worth stating plainly, since it is not obvious from the
command's name.

## 3. Withheld counters are cumulative — **closed 2026-08-27**

`state.withheldSinceNotice` was never zeroed, so successive notices read 5, 10,
15… A count that visibly mismatches what just happened trains the agent to
disregard the line — converting semi-transparent filtering back into the silent
kind, which defeats the notice's purpose. That matters more under fail-closed
redaction, where over-redaction is an expected outcome and the notice is what
keeps it honest (ADR-0008).

Closed by resetting on the notice file's *absence*: the PostToolUse hook already
deletes it once it has reported, so a missing file marks the end of a window.
Counts still accumulate across the several `/v1/invoke` calls one CLI invocation
makes, which is the behaviour wanted. Still interacts with §6 — two sessions
share the one file, so the window is per-machine rather than per-session.

## 4. Policy is centralized but not configurable

`config.js` holds every tunable in one place — but it is a source file, read
once at startup. Ethan has asked for this three times (most-requested change;
ranked below defects only). Wants: a config file (EDN matches `cli.edn`; JSON
needs no reader), reloaded on the same mtime-probe machinery that already
revalidates the included set, and a way to see the *effective* policy —
"why is this node not visible?" is currently answered by reading code.

## 5. Page vs. block is unmodelled — **closed by v0.2**

The model's answer: there is no distinction. One entity, six relationships;
`page` is a relationship, not a category; `create-page` stays refused
(settled 2026-08-27 — everything Claude writes is a descendant of `Claude's
Workspace`); the `page` branch joins the closure via `residentsOf`.

## 6. Concurrent sessions share one notice file

The proxy is deliberately a singleton, but the withheld-count handoff is one
file at a fixed path — two sessions cross-talk (counts only, never content).
Fix: key the notice by session id (the hook receives it on stdin; the proxy
can take it as a header). Do together with §3 — same code path.

## 7. The package is not installable

No README, no `bin` entry, `private: true`, absolute paths hardcoded in
[INSTALL.md](INSTALL.md)'s settings snippet. Fine for one machine. Before any
hand-off: a `bin` entry so hooks are commands rather than absolute paths, a
README for people (CLAUDE.md is for agents), paths resolved relative to the
repo.

## 8. Observability is thin

`/scope-health` answers "is it up" and nothing else. Absent: which policy
produced the included set, what was refused and why (a 403 tells the agent but
leaves Ethan no trace), timing. The failure mode actually hit during the build
— a redacted read surfacing as `target-not-found` — was diagnosable only by
reading code; a per-call trace (rows returned, omissions, columns treated as
entity columns) would have exposed every §1 hole on the first real query.

## 9. Deferred by design, listed so they are not rediscovered as bugs

- ~~**Clause injection**~~ — **built 2026-08-27**, `src/inject.js`. Not a
  spliced predicate: a **collection binding**, `[?b ...]`, appended to `:in` with
  the included ids as an input, so the engine unifies against the set instead of
  filtering after the fact. Nothing is assembled by string concatenation, and a
  binding on the variable itself cannot change a query's meaning the way a
  predicate landing in the wrong `or` branch can. A query the injector cannot
  read is forwarded untouched — injection only ever narrows, so failing to inject
  costs completeness, not safety. (History: v0.1 called it an optimisation; §1
  showed the "correct" half of that claim rested on redaction being complete, and
  §14 showed a case redaction could not reach at all.)
- **One graph per proxy.** Confirmed fine by Ethan; other graphs get 403.
- **No adversarial hardening.** Guardrail, not sandbox — standing posture. The
  proxy is bypassed by unsetting one env var, and the CLI will silently
  self-spawn an unproxied daemon if the var goes missing; both intended. This
  does not excuse §1: those holes are reachable by ordinary cooperative
  queries.
- **`refusedMethods` was assembled by observation** — superseded by v0.2's
  allowlist flip (§12), which removes the failure mode instead of documenting
  it.
- **Windows-shaped discovery.** `upstream.js` reads `~/logseq/server-list`
  directly because Node cannot spawn the bash-shim CLI (CLAUDE.md fact 12).
  Portable in principle, untested elsewhere.

## 10. Test coverage gaps

49 tests passed while every defect in §1–§3 was live — the most useful thing
this section can say. Still wanted, v0.2-adjusted:

- A generated matrix over find-spec shapes (value-only projections, collection
  and scalar specs, ref attributes in value position, aggregates, pull inside
  `:find`) — under fail-closed semantics these assert over-redaction, which is
  cheap to state and hard to get wrong.
- ~~One test per `OP_TARGETS` entry, both directions, from real fixtures~~ —
  done with §2, including explicit refusal of `:transact` and
  `:batch-import-edn`.
- The parity and integration suites skip themselves when the graph is
  unreachable; a green run that tested nothing looks like a green run. No CI.
- The scratch graph used for write verification was deleted; recreating it is
  manual. Worth a script when writes get touched (same work as §2's fixtures).

## 11. Graph scaffolding and reorganisation — **closed 2026-08-27**

The `Projects`/`Blog-Content` scaffolding entries die with v0.1's `allowTags`,
and the graph was re-measured after Ethan's reorganisation. New baseline, in
MODEL.md with queries: 48,385 `parent` relationships (cardinality one,
verified); 43,741 nodes deeper than one step still reached by `page` in one
step; `creative` 42 associated / `private` 22, with `refs` and `tags` counts
identical for both — the association collapse is currently free. Per
CLAUDE.md fact 9, prefer re-measuring over diffing.

## 12. Unknown read methods are forwarded by default — **closed 2026-08-27**

Found by the 2026-08-27 code review, absent from §1's fix plan and v0.1's docs:
every method not in `WRITE_METHODS` and not in `refusedMethods` was forwarded
with only the generic `:db/id`-map redaction. A new bulk method in a Logseq
update would have passed unfiltered, silently.

Closed by `config.readMethods`, a default-deny table naming the pattern for each
admitted method (ADR-0008). The CLI's read set was captured rather than guessed:
driving every `list`, `search`, `show`, `query` and `graph` command through a
transparent proxy produced **nine** methods. Two findings from that capture are
worth keeping:

- **`search block|page|tag|property` all go through `thread-api/q`.** There is no
  separate search method, so pattern-1 clause injection covers search too — the
  single most valuable read surface to constrain.
- **`list asset` reaches `pull` by lookup ref** (`[:db/ident :logseq.class/Asset]`)
  rather than by entity id. Anything reasoning about pull arguments must expect a
  vector there, not just a number.

`validate-db` is excluded deliberately: it reports over the whole graph and dumps
full block content for every entity it flags. Verified — it now returns 403.

The graph guard's self-disarm on a missing or non-string repo is fixed in the
same change: it refuses instead of falling through.

## 13. Two upstream behaviours the boundary must treat as ground truth

From the 2026-08-27 source survey; both also recorded as workspace CLAUDE.md
facts with verification recipes.

- **`pull` results are expanded server-side.** `with-parent` re-pulls every
  `refs` target with `[*]` after the request's selector is honoured — so
  selector rewriting can never make `pull` safe; it is pattern-2 by the
  server's own behaviour, permanently.
- **`apply-outliner-ops` carries a `:transact` op** (raw tx-data) and
  `:batch-import-edn`. A write gate that admits the method without denying
  these ops by name is fully bypassable. v0.1's gate likely refuses them by
  accident (unrecognised-op fail-closed); v0.2 refuses them by decision, with
  tests. Also: `apply-outliner-ops` is absent from the server's own
  `write-methods` lock set — never assume that set is the write surface.

## 14. Aggregates bypass the included set — **closed 2026-08-27**

Found by running queries through the live proxy. An aggregate column is
classified `AGGREGATE` and passed through, correctly — 99 as a count is not node
99 — but there is then no row to drop, so the aggregate was computed over the
whole graph:

```
[:find (count ?b) :where [?b :block/title ?t]]   → 50297, against 334 included
```

Two distinct problems in one. It is a **wrong answer** to a reasonable question
long before it is a disclosure: the agent's world is 334 nodes and it was told
50,297. And a `count` narrowed by a title predicate is an existence oracle over
excluded content — slow, but reachable by ordinary cooperative queries, which is
the line §9's deferred-hardening posture draws.

Closed by pattern-1 injection (§9), which is the only thing that could: there is
nothing here for a post-filter to filter. The count now returns 333, and the
title-narrowed oracle returns nothing.

Recorded as its own section rather than folded into §9 because it is the concrete
demonstration that injection was correctness and not optimisation — v0.1 had
filed it under performance.

---

## 15. Injection silenced the notice on empty results — **closed 2026-08-27**

Found while rehearsing a test run, which is the only way it could have been
found: it is invisible to the suite and to any single command's output.

Pattern 1 withholds nothing *by construction*. Out-of-scope rows are never
matched, so `omissions` is zero and `recordWithholding` returned early — no
notice file, and the PostToolUse hook stayed silent. Before injection the same
query was post-filtered, dropped rows, and produced a count.

The acute case is the empty result, because the CLI renders it as
`page-not-found`:

```
logseq query --query '[:find ?b :where [?b :block/title "<out of scope>"]]'
  →  (no rows, and before this fix, no notice)
```

That is the v0.1 failure §8 calls the most expensive one — a redacted read
reaching the agent as absence — reintroduced by the fix for §14. An agent that
believes the node does not exist will say so, and Ethan is the one who finds out
it does.

Closed by a `blankScoped` counter on the notice: a constrained query that comes
back with no rows at all is reported, and the hook says the query ran against
the in-scope set rather than reporting a count it cannot have.

Two limits, both deliberate. **Only the empty case is announced** — a line on
every query is wallpaper within a session, and an agent that has learned to skip
the line is back to silent filtering (§3 is the same argument). And a
**partially** shortened result is still unannounced: saying how much was left out
means running the query unconstrained to compare, which is the work injection
exists to avoid. An agent can still form a wrong belief about *how many* X exist,
just not about whether a specific X does.

The near miss worth recording: the first probe used a page title that does not
exist in the graph at all, and `page-not-found` was read as a scoping failure.
The genuinely out-of-scope page went through `pull`, was post-filtered, and
notified correctly all along. **Probe with something you have confirmed exists**,
or the two indistinguishable outcomes get conflated — which is the very
confusion this section is about, one level up.

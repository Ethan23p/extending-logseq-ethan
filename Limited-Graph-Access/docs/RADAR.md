# On the radar

Known rough edges and open questions, written down so the next session does not
have to rediscover them. Ordered by what most constrains the next iteration.
Section numbers are stable — MODEL.md and the ADRs cite them — so a resolved
section is marked **closed** rather than deleted.

**Status 2026-08-27:** the [v0.2 model](v0.2/MODEL.md) is agreed, the graph has
been re-measured (§11 closed), and two review passes — one over the code, one
over the Logseq source — added §12–§13. The ADRs have since been reworked
(0007 policy, 0008 boundary), so the remaining sequence is: write fixtures
(§2), then code, starting with §12.

The v0.1 claim still needs qualifying: the proxy works, and reads are redacted
correctly *for the query shapes the tests exercise*. Fix §1 (via v0.2's
fail-closed rework) before relying on the boundary — the graph is now
organised, so the holes are no longer theoretical.

---

## 1. Redaction has confirmed holes in `analyseFind` — closed by v0.2, by design

Three holes (1a value columns unchecked, 1b non-tuple find specs bypass, 1c
ref-valued columns not treated as entities) plus a fourth found 2026-08-27:
**a pull map carrying no `:db/id`** (`redact.js:99-102` — e.g.
`(pull ?b [:block/title])`) is never dropped; the backstop only backstops
pulls that happen to select `:db/id`. All share one root cause: `analyseFind`
reasons about the projected column when the thing that determines inclusion is
the entity bound in `:where`, and every error leaks rather than over-redacts.

The repro script (synthetic scope `{1,2}`, no live graph needed):

```bash
node -e "const transit=require('transit-js'), edn=require('./src/edn'), redact=require('./src/redact'), tv=require('./src/tv'); const scope=new Set([1,2]); const show=(l,q,r)=>{const o=redact.redactQueryResult(r,edn.read(q),scope); console.log(l,JSON.stringify(tv.plain(o.result)),JSON.stringify(o.stats));}; show('A','[:find ?title :where [?b :block/title ?title]]',transit.set([['Mental Health Diary'],['ok']])); show('B','[:find [?b ...] :where [?b :block/title ?t]]',transit.list([1,3,99])); show('C','[:find ?p :where [?b :block/parent ?p]]',transit.set([[3],[1]]));"
```

**Do not patch these.** The v0.1 review established that tracking entity
contributions through `:where` means statically analysing a language we do not
control (rules, `or-join`, function bindings) — a static analyser for someone
else's language that fails open. v0.2 dissolves the holes instead:
**fail closed** (when analysis cannot *prove* a column safe, drop the row —
over-redaction is visible through the notice; leaks are not) plus **pattern-1
clause injection**, which makes row analysis a backstop rather than the
mechanism everything rests on. Neither half is sound alone; the pair is.

## 2. The write gate mis-reads the ops it knows and misses half of them

**Fixtures captured 2026-08-27** — `test/fixtures/outliner-ops.json`, one real
payload per op, with the command that produced it. The prerequisite is done; the
fixes are owed, and there are more of them than this section used to claim.

Ordinary CLI use produces **eight** ops. `TARGETED_OPS` (`writes.js:23-28`)
names four.

- **2a. `move-blocks` checks the destination but not the sources**
  (`writes.js:25`) — an agent can lift any node in the graph into the
  workspace. Confirmed against the fixture: arg 0 is the source list, arg 1 the
  destination. v0.2's `OP_TARGETS` index-lists fix this (~5 lines), and the
  policy is settled: both endpoints inside, in both directions.
- **2b. `save-block` is refused unconditionally** (`writes.js:26` +
  `collectUuids` at 142–148, which never reads a transit map) — the agent can
  create a block in its workspace and never revise it. Confirmed: arg 0 is a
  map, `{:block/uuid …, :block/title …}`, not a uuid. Needs a transit-map
  extractor.
- **2c. Three ops are absent and therefore refused** — and one of them matters
  a great deal for UX. `batch-set-property` and `batch-remove-property` carry
  every property write, **including tagging**: `--update-tags` compiles to
  `batch-set-property` on `:block/tags` with the tag's entity id as the value.
  As built, Claude cannot tag or set a property on its own work. `delete-page`
  is the third, and it is shaped unlike the others — a **bare uuid** at arg 0
  where every other op carries a list, so `OP_TARGETS` must tolerate both.

All of it is one mistake: a one-index-per-op table applied to ops whose shapes
differ, assembled by observation, with no signal when it is wrong rather than
merely incomplete. `test/writes.test.js` has no `save-block` test at all, which
is how 2b survived; the fixtures now make the omissions checkable.

One consequence to accept rather than fix: **`create-page` also creates tags**
(`["creative", {:class? true}]`). Refusing it means Claude cannot create a tag,
only apply an existing one. Consistent with ADR-0003 — a tag is a node outside
the workspace — but worth stating plainly, since it is not obvious from the
command's name.

## 3. Withheld counters are cumulative, so the notice is wrong after the first

`state.withheldSinceNotice` (`proxy.js:126`) is never zeroed, so successive
notices read 5, 10, 15… A count that visibly mismatches what just happened
trains the agent to disregard the line — converting semi-transparent filtering
back into the silent kind, which defeats the notice's entire purpose. Fix:
zero the counters inside `writeNotice()`; the file is the handoff point.
`test/integration.test.js:142` asserts only `withheldRows > 0`, which is why
this survived — tighten it in the same change. Interacts with §6.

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

- **Clause injection** — no longer deferred: it is v0.2's pattern 1, on the
  correctness path. (History: v0.1 called it an optimisation; §1 showed the
  "correct" half of that claim rested on redaction being complete.)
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
- One test per `OP_TARGETS` entry, both directions, from real fixtures (§2) —
  including explicit refusal of the `:transact` and `:batch-import-edn` ops.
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

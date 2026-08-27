# v0.3 — what is left

Drafted 2026-08-27, after v0.2 landed and was exercised against the live graph.
This gathers everything still owed into one place so the radar can go back to
being a list of surprises rather than a backlog.

**Not yet ratified by Ethan.** The grouping and the ordering are proposals; the
open questions are at the bottom.

## Where the line is now

v0.2 is built and verified end to end against `Logseq-DB-Aurelius`:

- **Reads.** 334 nodes included out of 50,297 titled. One ordinary search
  withheld 17,131 rows across five calls. Redaction fails closed, with
  provenance tracking so `[:find ?b ?title …]` still works.
- **Writes.** All eight `apply-outliner-ops` ops gated op-by-op against the
  workspace closure; insert / revise / tag / untag / delete round-tripped inside
  `Claude's Workspace` and were refused outside it, live.
- **Surface.** Default-deny allowlist; `validate-db` and the bulk families return
  403 with a message the CLI surfaces verbatim.
- 86 tests, none skipped — the live suites do run against the real graph.

The honest caveat: **this is the guardrail working, not a boundary that has been
attacked.** Two of the three defects fixed today were found by running the real
thing, not by the suite, and the third (§2d) was invisible to 28 passing tests.

## Owed from v0.2

### 1. Pattern-1 clause injection for `thread-api/q`

The last item of the agreed v0.2 sequence, and the only one not done. Constrain
the query before it runs instead of filtering what comes back.

It is not merely an optimisation, and today's smoke test shows why. **Aggregates
bypass the included set completely**, because a `(count ?b)` column is classified
`AGGREGATE` and passed through — there is no row to drop:

```
[:find (count ?b) :where [?b :block/title ?t]]                    → 50297
[:find (count ?b) :where [?b :block/title ?t] [(includes? ?t "…")]] → an existence oracle
```

Both are reachable by an ordinary cooperative query. The first is a *wrong
answer* to a reasonable question — the agent's world is 334 nodes and it is told
50,297 — before it is anything about disclosure. Post-filtering cannot fix
either; a constrained `?b` fixes both at once.

Recommendation: **finish this as v0.2**, not as v0.3's headline. It is scoped,
it is on the correctness path, and shipping a version whose stated model it does
not implement is the thing that made v0.1 confusing to return to.

## v0.3 proper

### 2. Policy you can see and change without reading code

Ethan's most-requested change, asked for three times (RADAR §4), plus the half of
§8 that shares its answer.

- Policy in a file, reloaded on the same mtime probe that already revalidates the
  included set. EDN matches `cli.edn`; JSON needs no reader.
- **"Why is this node not visible?"** answerable without reading `scope.js` —
  the five rules are a precedence chain, so the honest answer is *which rule
  fired*, and the computation already knows. Today it is thrown away.
- The *effective* policy visible somewhere: which titles the targets resolved to,
  how `specialisationsOf` widened them, how big the included set came out.

This is one feature wearing two radar numbers, and it is the one that changes
Ethan's daily experience rather than the code's correctness.

### 3. Enough observability to diagnose the next one from outside

RADAR §8. Every defect fixed today was diagnosed by instrumenting from the
outside — the capture proxy, a hand-built replay of the wire bytes. That worked,
but it is a tool a person has to remember exists.

Wanted: a per-call trace (method, rows in/out, omissions, which columns were
treated as entity columns, refusals with reasons). The failure that cost the most
time in v0.1 — a redacted read surfacing to the CLI as `target-not-found` — would
have been one line of trace. A 403 tells the agent and leaves Ethan no record.

### 4. Per-session notices

RADAR §6. Two sessions share one notice file at a fixed path, so withheld counts
cross-talk between them. The hook already receives a session id on stdin; the
proxy can take it as a header. Same code path as the §3 reset, which is done.

### 5. Installable rather than wired by hand

RADAR §7. No README (CLAUDE.md is written for agents), no `bin` entry, absolute
paths in the settings snippet — which already broke once when the project moved
into a subdirectory. Before this leaves one machine: `bin` entries so the hooks
are commands, paths resolved relative to the repo, a README for people.

### 6. Coverage aimed at what these tests kept missing

RADAR §10, sharpened by today. The suite has now been green across three separate
live defects, and each miss had the same shape: **the test's stand-in was more
permissive than the thing it stood for.** §2d is the clearest — the fake resolver
stringified its argument exactly as leniently as the bug did, so a list and a
uuid were the same value to it.

- A generated matrix over find-spec shapes (value-only projections, collection
  and scalar specs, ref attributes in value position, aggregates, pull inside
  `:find`). Under fail-closed these assert over-redaction, which is cheap to
  state and hard to get subtly wrong.
- Doubles that are *stricter* than the real dependency, as the write tests now
  are. A stand-in that accepts what the graph would reject is not a test.
- The live suites skip cleanly with no graph, which means a green run can test
  nothing. There is no CI. At minimum, make "did the live tests actually run"
  visible in the output.
- A script to recreate the scratch graph. It was deleted after the fixtures were
  captured, and recreating it is manual.

## Deliberately still out of scope

Unchanged from RADAR §9, restated so v0.3 does not quietly acquire them:

- **No adversarial hardening.** Guardrail, not sandbox. The proxy is bypassed by
  unsetting one env var, and the CLI will self-spawn an unproxied daemon if the
  variable goes missing. Both intended. This does not excuse holes reachable by
  ordinary cooperative queries — which is why §1 above is owed, not deferred.
- **One graph per proxy.** Others get 403.
- **Windows-shaped discovery.** Portable in principle, untested elsewhere.

## Open questions

1. **Does clause injection ship as v0.2 or head v0.3?** Recommendation above:
   finish it as v0.2.
2. **Ordering within v0.3.** The config file is the most-wanted; observability is
   the one that makes the *next* defect cheap. They are independent.
3. **How much does the aggregate channel bother you?** Injection closes it either
   way. The question is whether it is worth a stopgap first — refusing aggregate
   find specs outright would be one line and would cost the agent every legitimate
   count.

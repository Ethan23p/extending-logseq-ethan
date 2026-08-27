# v0.3 — what is left

Drafted 2026-08-27, after v0.2 landed and was exercised against the live graph.
This gathers everything still owed into one place so the radar can go back to
being a list of surprises rather than a backlog.

Ethan ratified the two decisions this doc opened with (injection ships as v0.2;
no aggregate stopgap) on 2026-08-27, and both are reflected below. **The v0.3
grouping and ordering are still proposals.**

## Where the line is now

v0.2 is complete and verified end to end against `Logseq-DB-Aurelius`:

- **Reads.** 333 nodes included out of 50,297 titled. Queries are constrained
  before they run (collection binding on every entity variable) and the result is
  still judged on the way back; redaction fails closed, with provenance tracking.
- **Writes.** All eight `apply-outliner-ops` ops gated op-by-op against the
  workspace closure; insert / revise / tag / untag / delete round-tripped inside
  `Claude's Workspace` and were refused outside it, live.
- **Surface.** Default-deny allowlist; `validate-db` and the bulk families return
  403 with a message the CLI surfaces verbatim.
- 98 tests, none skipped — the live suites do run against the real graph.

The honest caveat: **this is the guardrail working, not a boundary that has been
attacked.** Three of the four defects fixed on 2026-08-27 were found by running
the real thing rather than by the suite, and one of them (RADAR §2d) was
invisible to 28 passing tests written specifically for that module.

## Nothing is owed from v0.2

Ratified 2026-08-27 and then done the same day: clause injection shipped as
v0.2's last piece rather than heading this list. It closed RADAR §14 —
`[:find (count ?b) …]` returned 50,297 against 334 included nodes, a wrong
answer to an ordinary question that post-filtering could never have mended,
since a count leaves no row to drop. It now returns 333.

It also bought back what fail-closed redaction had cost: `[:find ?t …]` projects
no id, so post-filtering had to drop every row, and it now returns in-scope
titles again. That was the "without hampering their capacity for browsing and
searching" line in the design doc.

## v0.3

### 1. Policy you can see and change without reading code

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

### 2. Enough observability to diagnose the next one from outside

RADAR §8. Every defect fixed today was diagnosed by instrumenting from the
outside — the capture proxy, a hand-built replay of the wire bytes. That worked,
but it is a tool a person has to remember exists.

Wanted: a per-call trace (method, rows in/out, omissions, which columns were
treated as entity columns, refusals with reasons). The failure that cost the most
time in v0.1 — a redacted read surfacing to the CLI as `target-not-found` — would
have been one line of trace. A 403 tells the agent and leaves Ethan no record.

### 3. Per-session notices

RADAR §6. Two sessions share one notice file at a fixed path, so withheld counts
cross-talk between them. The hook already receives a session id on stdin; the
proxy can take it as a header. Same code path as the §3 reset, which is done.

### 4. Installable rather than wired by hand

RADAR §7. No README (CLAUDE.md is written for agents), no `bin` entry, absolute
paths in the settings snippet — which already broke once when the project moved
into a subdirectory. Before this leaves one machine: `bin` entries so the hooks
are commands, paths resolved relative to the repo, a README for people.

### 5. Coverage aimed at what these tests kept missing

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

### Added 2026-08-27, from rehearsing a test run

Walking through [TESTRUN.md](../TESTRUN.md) as a user rather than as the author
turned up RADAR §15 — injection had silenced the withholding notice on empty
results — and two things that belong to §1 and §2 above rather than to a new
theme:

- **A partially shortened result is still unannounced.** §15 reports the empty
  case only; an agent can still form a wrong belief about how many X exist. A
  real fix needs the counterfactual count, which means running the query
  unconstrained — the work injection exists to avoid. Cheaper answers welcome.
- **Refusals go to the agent and leave no record for Ethan.** Already §2, but the
  test run makes it concrete: the only way to know what a session was refused is
  to have been watching its stderr.

## Deliberately still out of scope

Unchanged from RADAR §9, restated so v0.3 does not quietly acquire them:

- **No adversarial hardening.** Guardrail, not sandbox. The proxy is bypassed by
  unsetting one env var, and the CLI will self-spawn an unproxied daemon if the
  variable goes missing. Both intended. This does not excuse holes reachable by
  ordinary cooperative queries — which is the line RADAR §14 fell on the wrong
  side of, and why injection was finished rather than deferred.
- **One graph per proxy.** Others get 403.
- **Windows-shaped discovery.** Portable in principle, untested elsewhere.

## Open question

**Ordering within v0.3.** The config file is the most-wanted and the one that
changes Ethan's daily experience; observability is the one that makes the *next*
defect cheap to find, and on this project's record there will be one. They are
independent, so either can go first.

*(Settled 2026-08-27: injection shipped as v0.2's last piece, and the aggregate
channel got no stopgap because injection closed it the same day.)*

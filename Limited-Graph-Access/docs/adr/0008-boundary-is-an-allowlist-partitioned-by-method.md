---
status: accepted
amends: 0002-scoped-cli-wrapper.md
---

# The read surface is an allowlist, partitioned by method, and fails closed

Three decisions about *how* the boundary filters, taken together on 2026-08-27
because each is unsound without the others:

1. **The read surface is an allowlist.** Methods not named are refused, not
   forwarded.
2. **Filtering is partitioned per method**, not chosen per design. Constraining
   the query and filtering the result are both used, each where it works.
3. **Analysis that cannot prove a result safe drops it.** Over-redaction is
   visible through the omission notice; a leak is not.

This amends [ADR-0002](0002-scoped-cli-wrapper.md)'s closing section, "Redaction
primary, clause injection secondary". That ADR's decision — interpose on the CLI
via `LOGSEQ_CLI_BASE_URL` — stands untouched, and so does its finding that a
scoped `:where` cannot bound what `pull` returns. What changes is the conclusion
drawn from it: query constraint was called an optimisation layered on complete
redaction, and the redaction underneath turned out not to be complete
([RADAR §1](../RADAR.md)).

## Why an allowlist

v0.1 forwarded any method that was neither a known write nor on an
observation-assembled refusal list (`proxy.js:189-190` against `config.js:37-45`),
carrying only a generic `:db/id`-map redaction. A new bulk read method in a
Logseq update would therefore pass unfiltered and silently — the deepest
fail-open in the build, and one no test could have caught, since it is about
methods nobody has seen yet.

The 2026-08-27 source survey makes the fix free. The CLI's read set is small and
known, so default-deny costs no capability at all: the CLI never calls `datoms`,
`transact`, `get-blocks`, or `search-blocks`. A method that appears later fails
loudly and gets a considered decision, which is the entire point.

The same reasoning applies one size down: the graph guard silently disarms on
unexpected argument shapes (`proxy.js:156-158`). It should refuse.

## Why a partition rather than a choice

Ethan named two acceptable patterns — constrain the query, or filter afterwards
and report the omissions. The temptation is to pick one. The methods do not
allow it:

| Method | Pattern | Why |
|---|---|---|
| `q` | constrain, with post-filter as backstop | the query form sits at a fixed argument position; ground-value `:where` clauses referencing pre-resolved node ids can be appended without touching `:in`, whose arity must keep matching the inputs |
| `pull` | **post-filter, permanently** | the server re-pulls every `refs` target with a full `[*]` selector *after* the request's selector is honoured (`with-parent`, `common/initial_data.cljs:61-77`) |
| `cli-list-*`, `get-block-refs`, `get-block-parents` | post-filter | no query position exists to constrain |
| everything else | refused | see above |

`pull` is the interesting row. It is not that constraining `pull` is hard — it is
that the server expands the result past whatever we ask for, so no rewriting of
the request can ever bound the response. Post-filtering `pull` is not a fallback
we settled for; it is the only correct treatment, and it will stay that way until
Logseq changes.

## Why fail-closed, and why it needs the other two

`analyseFind` reasons about the *projected column* when the thing that determines
inclusion is the entity bound in `:where`. Four holes were confirmed by review,
and they share that one root cause rather than being four oversights. The v0.1
review established that closing them properly means statically analysing a
language we do not control — rules, `or-join`, function bindings — and every
error in such an analyser leaks.

So it stops trying to be right and starts being conservative: when a column
cannot be *proven* safe, drop the row. On its own that would be unusable, because
an honest analyser is uncertain about a great deal. Paired with clause injection
it is fine — by the time results come back from `q`, the query itself has already
excluded what it should, and the row analysis is a backstop being asked to
approve things it can mostly prove.

Neither half is sound alone. Injection alone returns nodes nobody asked for
(ADR-0002's verified example). Fail-closed redaction alone withholds so much it
would train the agent to route around the boundary. The pair is the decision.

**Ratified by Ethan, 2026-08-27**, and worth recording because it trades against
his most-repeated requirement — that none of this hamper the agent's capacity to
browse and search. His design doc already answers it: *"if ever the User intended
to associate a node but forgets, the remedy is as simple as tagging the relevant
nodes."* The two failure directions are not comparable. Over-redaction is
self-announcing and costs one tag; a leak is silent and costs the thing this was
built to prevent. That asymmetry, not caution for its own sake, is why the
uncertain case drops the row.

## Consequences

- **Over-redaction becomes a real, expected failure mode**, and the omission
  notice becomes the thing that keeps it honest — which is why the notice's
  cumulative-counter bug ([RADAR §3](../RADAR.md)) is a correctness issue and not
  cosmetics. A count that visibly mismatches what just happened trains an agent
  to ignore the line.
- **`refusedMethods` disappears**, along with the observation that assembled it.
- **Tests assert over-redaction** rather than exact results for exotic find
  shapes, which is cheap to state and hard to get wrong.
- **The order of work is fixed by cost, not by importance**: the allowlist flip
  is the cheapest fail-closed win in the codebase and lands first.

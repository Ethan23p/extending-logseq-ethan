---
status: accepted
---

# The scope closure is computed in JS, not by Datalog's recursive rule

Computing the scope set with Logseq's shipped recursive `parent` rule costs
~2.6 s per policy set, so a full recompute is ~5.2 s. That is tolerable once at
startup and intolerable on any request that has to revalidate.

**Decision:** fetch flat inputs and do the transitive closure in the proxy.

A handful of cheap queries — the seeds for each policy set, and **every
`:block/parent` relationship as a flat pair list** — then build an index and walk
it iteratively.

*The seed queries changed with [ADR-0007](0007-inclusion-by-association.md):
there were four, one of them fetching nodes referencing `Mental Health Diary`,
and now there are three symmetrical ones reading `:block/refs`. The decision
below is about the closure, not the seeds, and is unaffected — as are the
measurements, which are dominated by the relationship fetch.*

## Measured, 2026-08-25

| | Recursive rule | Flat + JS closure |
|---|---|---|
| All parent edges (48,187) | — | 0.26 s query |
| Allow set | 2.6 s | \} |
| Deny set | 2.6 s | \} 64 ms closure |
| **Total** | **~5.2 s** | **~0.4 s** (est. over HTTP) |

The 64 ms is measured. The 0.4 s total is estimated by subtracting the measured
CLI process-spawn floor (~0.6 s per invocation) from the four fetches, which
took 2.06 s through the CLI. The proxy speaks to `/v1/invoke` directly and pays
no spawn cost. **Worth re-measuring once the proxy exists** rather than taking
the estimate on faith.

Both sets came out **identical to the Datalog implementation** — allow 142, deny
565 — which is the cross-check that makes this safe to adopt.

## Consequences

**We now own a reimplementation of Logseq's `parent` semantics.** The shipped
rule and our closure agreed exactly on 2026-08-25, and nothing guarantees they
keep agreeing across Logseq versions. Keep a test that computes both ways and
asserts equality; it is a few seconds to run and it is the only thing standing
between a Logseq change and a silently wrong scope set.

**The flat edge list is the whole hierarchy, unfiltered.** 48,187 pairs, 653 KB.
It contains no titles or content — only `[child parent]` id pairs — so it
carries structure, not material. That distinction matters: the proxy handles the
shape of the entire graph in order to decide what leaves it, which is fine, but
it means "the proxy never touches withheld data" would be false if anyone
claimed it.

**Incremental cache updating is now unnecessary.** Ethan proposed maintaining a
verified-id cache updated only for new items. That instinct was right when a
recompute cost 5 s; at 0.4 s the bookkeeping costs more than it saves — and an
incremental scheme has a genuinely hard case, since re-tagging one high node
changes the verdict for its whole subtree while bumping only its own timestamp.
Recompute wholesale; it is cheap now.

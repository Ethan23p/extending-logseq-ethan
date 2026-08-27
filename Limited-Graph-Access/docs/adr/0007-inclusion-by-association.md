---
status: accepted
supersedes: 0004-exposure-policy-semantics.md
---

# Inclusion by association; exclusion wins

A node crosses the boundary if it is **associated with a designated node** —
`creative` — or inherits that association from an ancestor. It does not cross if
it is associated with `private`, or inherits *that*. Everything else stays where
it is: excluded by default, by omission rather than by any rule.

Resolved by Ethan on 2026-08-27, superseding
[ADR-0004](0004-exposure-policy-semantics.md), which described a policy shaped
around a graph where almost nothing was associated with `creative` and exclusion
carried the whole burden. He has since reorganised the graph, which lets the
policy become the simple thing it should have been.

The full model — one entity, six relationships, five traversals, with the
measurements behind each claim — is [v0.2/MODEL.md](../v0.2/MODEL.md). This ADR
records what was decided and why. Where the two ever disagree, MODEL.md is the
model and this is the history.

## Association is one relationship, not three

`tags`, `refs`, and `link` are all association-bearing. Ethan's framing: *"how
could a node mention a concept and then not be associated with it?"* — with
`link` the strongest form of the same thing. The policy therefore tests
`tags ∪ refs ∪ link`, and nothing anywhere distinguishes them.

This costs nothing to implement and nothing to check. Logseq's outliner pipeline
already folds `tags` targets and the `link` target into `:block/refs`
(`deps/outliner/.../pipeline.cljs:126-136`), so reading `:block/refs` alone reads
all three. And it changed no verdict on the graph as it stood: on 2026-08-27 the
`refs` count and the `tags` count were identical for both designated nodes — 42
for `creative`, 22 for `private`. If `refs` ever exceeds `tags`, the excess is
mention-only association, which is the intended semantics rather than a
regression.

## Precedence

First match wins. *Associated* means the union above. `I` is the inclusion set
widened by `specialisationsOf`; `X` likewise.

| # | Condition | Result |
|---|---|---|
| 1 | node is associated with anything in `X` | excluded |
| 2 | node is associated with anything in `I` | included |
| 3 | any ancestor of node, or its `page` target, is excluded by 1 | excluded |
| 4 | any ancestor of node, or its `page` target, is included by 2 | included |
| 5 | otherwise | excluded |

**Explicit beats inherited**, exactly as in ADR-0004 — a node associated with
`creative` inside an excluded region still crosses, which is what makes the two
halves of Ethan's intent consistent. What changed is rules 3 and 4: they are now
symmetric, both walking ancestry, with exclusion winning wherever both reach.
ADR-0004 chose that tie-break tentatively and flagged it open; it is now settled,
and it follows from rule 5 rather than merely matching it.

**One correction, applied after the table.** A node with a `link` relationship
crosses only if its target crosses. It holds no content of its own, so judging it
by its own associations or ancestry would let it carry content whose home is
excluded. Logseq's own rules carry the same guard,
`[(missing? $ ?b :block/link)]`.

## What this retires

- **The `refs` deny rule.** ADR-0004 excluded any node whose `refs` targeted an
  excluded node, and in practice that rule *was* the policy — 397 of 491 nodes.
  v0.2 does not weaken it so much as point it both ways: `refs` now feeds rules
  1 and 2 alike.
- **The four-part `Mental Health Diary` set.** A node-id deny list was an
  artefact of having no general exclusion mechanism. Exclusion now takes the same
  shape as inclusion, so the hub page needs no special case — associate it with
  `private` and the ordinary rules carry it.
- **The ancestors rule and `orphaned`.** ADR-0004 exposed an included node's
  ancestors for legibility, and dropped the whole chain if any link in it was
  excluded. With opt-in inclusion those ancestors are now either already included
  (Ethan associated the node above) or deliberately not (he associated below it).
  Retiring the rule deletes the `orphaned` concept entirely.

**One narrowing, accepted deliberately.** Association with a node that is
excluded only by rule 5 — the default — spreads nothing. Only the designated sets
propagate. This is the one place v0.2 reaches less far than ADR-0004's refs rule
did, and it is the price of exclusion having the same shape as inclusion.

## What survives from ADR-0004

**The workspace is an inclusion seed, and this is forced.** `Claude's Workspace`
enters the included set matched **by title**, the way
[ADR-0003](0003-writes-confined-to-a-workspace-root.md) matches it. Not optional:
`upsert block --target-id` resolves its target with a *read* before it writes, so
if the workspace is excluded that read returns nothing, the CLI reports
`target-not-found`, and the write gate is never consulted — the one place an
agent may write becomes the one place it cannot. Verified end to end on a scratch
graph. It is independently right, too: the agent has to read back what it wrote,
and nothing under that root is Ethan's own content by construction. Rule 1 still
outranks it.

**Linked references only.** A node that mentions "Mental Health Diary" as plain
text carries no `:block/refs` relationship and is invisible to this policy —
verified against the blocks of the design conversation itself, which mention it
and do not self-exclude. Correct behaviour rather than a gap: the policy is about
where content lives, not keyword scanning. But it means neither set may ever be
described as "everything mentioning X".

**Counts drift; check ratios, not numbers.** ADR-0004 learned this the hard way
after quoting exact figures that were stale within two days. Every measurement
here is dated and paired with the query that reproduces it, and regression checks
should compare shapes rather than totals (workspace CLAUDE.md, fact 9).

## Consequences

- `denyNodes` disappears as a concept; the three policy sets — inclusion,
  exclusion, workspace — are structurally identical, each a set of nodes resolved
  by title at startup and widened by `specialisationsOf`.
- `src/scope.js` loses its refs-deny machinery and its ancestor-context block,
  and gains a `page` branch; the model is mostly deletion.
- Exclusion now depends on Ethan associating things with `private`. Rule 5 means
  the failure of *omission* is safe, but a node he forgets to exclude and does
  associate with `creative` will cross. That is the same exposure ADR-0001 names,
  and this policy narrows it rather than removing it.

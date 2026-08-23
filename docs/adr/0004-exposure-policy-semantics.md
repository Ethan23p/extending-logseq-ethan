---
status: accepted
---

# Exposure policy: explicit beats inherited

The scope set is `(allow set) − (deny set)` over node ids, computed once per
wrapper invocation and used twice — injected into the query, and as a redactor
over results ([ADR-0002](0002-scoped-cli-wrapper.md)). This ADR fixes what
those two sets are.

Resolved 2026-08-23 by Ethan, settling the two questions
`docs/BUILD-PLAN.md` previously recorded as blocking.

## Precedence

Evaluated in order; first match wins.

| # | Condition | Verdict |
|---|---|---|
| 1 | **Explicitly denied** — tagged `#private`; is `Mental Health Diary` (2238); or references it | Withheld |
| 2 | **Explicitly allowed** — tagged `#creative`, or any tag extending it | Exposed |
| 3 | Has an explicitly denied ancestor | Withheld |
| 4 | Has an explicitly allowed ancestor | Exposed |
| 5 | Otherwise | Withheld |

**Explicit beats inherited.** This is the load-bearing principle, and it is what
reconciles two of Ethan's statements that otherwise conflict: the deny
definition sweeps in *descendants* of denied nodes, while a `#creative` seed
sitting inside a denied subtree is meant to stay exposed. Rule 2 outranking
rule 3 is what makes both true.

**Rules 3 and 4 can both fire — 3 wins.** An untagged node beneath both an
allowed and a denied ancestor is withheld. This precedence was *not* specified
by Ethan; it was chosen fail-closed and should be revisited if it proves wrong
in practice.

## Ancestor context

An exposed node's ancestors' bodies are exposed too, so the node is legible in
context. **But if any ancestor is denied, no ancestor context is emitted at
all** — the node is returned orphaned rather than with a truncated chain.

Dropping the whole chain rather than just the denied link is deliberate: a
partial chain invites reconstructing what was removed from what surrounds it,
and the simpler rule is the one that can be checked at a glance.

The wrapper reports the omission — "ancestor context withheld" — for the same
reason it reports withheld counts at all ([ADR-0002](0002-scoped-cli-wrapper.md)).

## The deny set, precisely

`#private`: nodes tagged `#private`, plus their descendants.

`Mental Health Diary` (2238) is a **node, not a tag**, so it needs four parts,
all four of which Ethan specified:

1. the node itself
2. its descendants
3. nodes referencing it
4. descendants of those referencing nodes

Part 4 is not optional. Measured on the live graph: parts 1–3 come to 93 nodes,
all four come to **449**. References are not inherited downward, so omitting the
recursive step would leave **356 diary nodes exposed** — they live in journals
as descendants of blocks that link to the hub page, which is exactly how Ethan
uses it.

Measured deny sets: `#private` + descendants = 251; `Mental Health Diary` =
449; combined = 523 (overlap 177).

## Consequence: linked references only

A ref-based deny rule catches **linked** references. A node that merely mentions
"Mental Health Diary" as plain text has no `:block/refs` edge and is invisible
to this rule — verified: the blocks of this very design conversation mention it
in text and carry no edge, so they do not self-exclude.

That is the correct behaviour, not a gap: the policy is about where content
*lives*, not about keyword scanning. But it means the deny set must never be
described as "everything mentioning X".

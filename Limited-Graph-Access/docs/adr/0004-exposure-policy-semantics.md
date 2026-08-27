---
status: superseded
superseded-by: 0007-inclusion-by-association.md
---

# Exposure policy: explicit beats inherited

> **Superseded 2026-08-27 by
> [ADR-0007](0007-inclusion-by-association.md).** Kept as written, because what
> it got wrong is instructive and parts of it are still load-bearing.
>
> **Dead:** the four-part `Mental Health Diary` deny set and its drift table; the
> `refs` deny rule (`refs` is association now, feeding inclusion and exclusion
> alike); the ancestor-context rule and the `orphaned` concept; rules 3 and 4 as
> asymmetric halves. **Alive, carried into 0007:** explicit beats inherited; the
> workspace as a forced inclusion seed; linked-references-only; ratios over
> counts. **Still true and unglamorous:** the vocabulary here is v0.1's —
> "exposure", "allow/deny", "tagged", "subtree". [CONTEXT.md](../../CONTEXT.md)
> has the current terms.
>
> `src/scope.js` and `test/scope.test.js` still implement *this* document. That
> is the debt, not a disagreement.

Scope is `(allow set) − (deny set)` over node ids, computed once per invocation
and applied by redaction, with clause injection where a query exists
([ADR-0002](0002-scoped-cli-wrapper.md)). This ADR fixes what those two sets
are.

Resolved 2026-08-23 by Ethan. The mechanism that consumes this policy is still
being validated, but the policy itself is his call and is settled.

## Precedence

Evaluated in order; first match wins.

| # | Condition | Verdict |
|---|---|---|
| 1 | **Explicitly denied** — tagged `#private`; is `Mental Health Diary` (2238); or references it | Withheld |
| 2 | **Explicitly allowed** — tagged `#creative`, or any tag extending it; or *is* the workspace root | Exposed |
| 3 | Has an explicitly denied ancestor | Withheld |
| 4 | Has an explicitly allowed ancestor | Exposed |
| 5 | Otherwise | Withheld |

**Explicit beats inherited.** This is the load-bearing principle, and it is what
reconciles two of Ethan's statements that otherwise conflict: the deny
definition sweeps in *descendants* of denied nodes, while a `#creative` seed
sitting inside a denied subtree is meant to stay exposed. Rule 2 outranking
rule 3 is what makes both true.

Rule 5 is the whole reason a deny policy stays small: an untagged node is
withheld by omission, not by any rule. The deny policy exists only for content
the *allow* policy would otherwise sweep up — personal material sitting
underneath something tagged `#creative`.

**Rules 3 and 4 can both fire — 3 wins.** An untagged node beneath both an
allowed and a denied ancestor is withheld. Ethan did not specify this case; it
was chosen to match the default in rule 5 rather than to contradict it.
**Open** — revisit if it proves wrong in practice.

## The workspace root is an allow seed

`Claude's Workspace` enters the scope set at rule 2, matched **by title** the
way [ADR-0003](0003-writes-confined-to-a-workspace-root.md) matches it — not by
tag, and not by being listed in the allow tags. Its descendants follow at
rule 4.

This is forced, not chosen. `upsert block --target-id` resolves its target with
a *read* before it writes. If the workspace is outside the scope set that read
is redacted to nothing and the CLI reports `target-not-found` — the write gate
is never consulted, and the one place an agent is allowed to write is the one
place it cannot. Verified end-to-end on a scratch graph: the same write fails
with `target-not-found` before this rule and succeeds after it.

It is also independently right. The agent has to be able to read back what it
wrote, and nothing under this root is Ethan's own content by construction.

Rule 1 still outranks it: a node tagged `#private` that happens to sit under the
workspace stays withheld. The workspace is a seed, not a hole in the deny
policy.

*Verify:* `test/scope.test.js` covers all three claims synthetically. Live:
compute a scope set and assert every member of the workspace closure is in it —
they are computed by different code paths (`src/scope.js` and `src/writes.js`)
and have to agree.

## Ancestor context

An exposed node's ancestors' bodies are exposed too, so the node is legible in
context. **But if any ancestor is denied, no ancestor context is emitted at
all** — the node is returned orphaned rather than with a truncated chain.

Dropping the whole chain rather than just the denied link is deliberate: a
partial chain invites reconstructing what was removed from what surrounds it,
and the simpler rule is the one that can be checked at a glance.

The omission is reported — "ancestor context withheld" — for the same reason
withheld counts are reported at all ([ADR-0002](0002-scoped-cli-wrapper.md)).

## The deny set, precisely

`#private`: nodes tagged `#private`, plus their descendants.

`Mental Health Diary` (2238) is a **node, not a tag**, so it needs four parts,
all four of which Ethan specified:

1. the node itself
2. its descendants
3. nodes referencing it
4. descendants of those referencing nodes

Part 4 is not optional. Measured on the live graph: parts 1–3 come to 94 nodes,
all four come to **491**. References are not inherited downward, so omitting the
recursive step would leave **397 diary nodes exposed** — they live in journals
as descendants of blocks that link to the hub page, which is exactly how Ethan
uses it.

### These counts drift — use the ratio, not the number

| Set | 2026-08-23 | 2026-08-25 |
|---|---|---|
| `#private` + descendants | 251 | 293 |
| `Mental Health Diary`, all four parts | 449 | 491 |
| Combined deny set | 523 | 565 |
| `Mental Health Diary`, parts 1–3 only (**wrong**) | 93 | 94 |
| Graph size (nodes) | 49,646 | 50,184 |

Two days of ordinary journaling moved every figure. An earlier revision of this
ADR quoted the 2026-08-23 column as exact regression checks, which would fail
spuriously within a week.

**The durable check is the ratio, not the count.** Parts 1–3 versus all four
differ roughly **five-fold** — 94 against 491 — because most diary content lives
as descendants of referring blocks rather than as direct references. A deny set
in the low hundreds when it should be in the high hundreds means the recursive
step over referring nodes' descendants is missing. That signal survives drift;
`523` does not.

The allow set, for scale: **142** nodes on 2026-08-25.

## Consequence: linked references only

A ref-based deny rule catches **linked** references. A node that merely mentions
"Mental Health Diary" as plain text has no `:block/refs` edge and is invisible
to this rule — verified: the blocks of this very design conversation mention it
in text and carry no edge, so they do not self-exclude.

That is the correct behaviour, not a gap: the policy is about where content
*lives*, not about keyword scanning. But it means the deny set must never be
described as "everything mentioning X".

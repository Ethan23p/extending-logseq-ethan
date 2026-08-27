# The v0.2 domain model

**Status: draft, 2026-08-27.** Agreed with Ethan in conversation but not yet
implemented — the v0.1 code in `src/` does *not* work this way. This document is
the target, not a description. Nothing here is authoritative until it lands in
[CONTEXT.md](../../CONTEXT.md) and an ADR superseding
[0004](../adr/0004-exposure-policy-semantics.md).

Written in Ethan's vocabulary. Where this document and the code disagree, the
document is the intent and the code is the debt.

---

## Vocabulary discipline

These words are load-bearing. The v0.1 docs use several that are not.

**Use:** node, relationship, directed, origin, target, ancestors, descendants,
graph, traversal, closure, included, excluded, crossed.

**Do not use:** tree, sub-tree, nesting, flat, hierarchy, page (as a category of
thing), tag (as a verb or as a category of thing), parent/child (as nouns naming
a node — they are relative terms).

Ethan's rule, verbatim: *"a tree can always be described as a graph, and often
in-code 'trees' violate the terms of a tree; so we'll just say graph and make
relationships & directionality explicit."*

`page` and `parent` survive **only** as the names of relationships, never as
categories. A node is never "a page"; a node may have a `page` relationship.

## One entity

**Node.** That is the whole entity model. What v0.1 and the Logseq docs call a
block, a page, or a tag are all nodes; the differences are roles, and the policy
never needs to know which role a node holds. Roles are a useful abstraction for
reasoning and are deliberately absent from the implementation.

This closes [RADAR](../RADAR.md) §5, which asked for a research pass on
page-versus-block. There is no distinction to model.

## Six relationships

All directed, all node to node, all ground truth attributes. Written
`origin —name→ target`.

| Name | Attribute | Targets per origin | Meaning |
| --- | --- | --- | --- |
| `tags` | `:block/tags` | many | origin is associated with target |
| `extends` | `:logseq.property.class/extends` | many | origin inherits target's associations |
| `parent` | `:block/parent` | one | origin sits under target |
| `page` | `:block/page` | one | origin belongs to target |
| `refs` | `:block/refs` | many | origin mentions target |
| `link` | `:block/link` | one | origin borrows target's content |

One attribute that is **not** a relationship: `:block/title`, node to string.
Used exactly once, at startup, to resolve designated nodes by name.

*Verify the cardinalities before relying on them* — they are schema claims, and
CLAUDE.md fact 2 is that documentation states claims, not behaviour:

```
[:find ?b (count ?p) :where [?b :block/parent ?p]]
```

Every count should be 1.

## Five derived traversals

The policy is expressible in nothing but these. Each names a relationship and a
direction, so no traversal is ambiguous about which way it walks.

| Traversal | Definition |
| --- | --- |
| `ancestorsOf(n)` | follow `parent` from origin to target, repeatedly |
| `descendantsOf(n)` | follow `parent` from target back to origin, repeatedly |
| `residentsOf(n)` | follow `page` from target back to origin, once |
| `referrersOf(n)` | follow `refs` from target back to origin, once |
| `specialisationsOf(n)` | follow `extends` from target back to origin, repeatedly |

`descendantsOf` and `residentsOf` reach the same nodes in the ordinary case, but
`residentsOf` needs one step where `descendantsOf` needs repeated traversal.
**Take the union of both** until they are measured to agree; then drop one as a
cost optimisation, not as a model change.

*Verify they agree:*

```
[:find ?p ?a :in $ ?b :where [?b :block/page ?p] [?b :block/parent ?a]]
```

For any node more than one `parent` step below its `page` target, `?p` and `?a`
must differ. If they are always equal, `page` is not reaching in one step and
`descendantsOf` is the only option.

## Policy

Three configurable sets of nodes, each resolved by title at startup. Sets, not
single nodes — Ethan has narrowed to one each but asked to keep the flexibility.

| Set | Current membership | Purpose |
| --- | --- | --- |
| `inclusionTargets` | the node titled `creative` | a `tags` relationship to one of these includes the origin |
| `exclusionTargets` | the node titled `private` | a `tags` relationship to one of these excludes the origin |
| `workspaceTargets` | the node titled `Claude's Workspace` | writes must land under one of these |

Each set is widened by `specialisationsOf` — a `tags` relationship to a node
that `extends` `creative` counts as a relationship to `creative`.

## Precedence

**Approved by Ethan, 2026-08-27.** First match wins. `I` = `inclusionTargets`
widened by `specialisationsOf`; `X` = `exclusionTargets` likewise.

| # | Condition | Result |
| --- | --- | --- |
| 1 | node has `tags` targeting anything in `X` | excluded |
| 2 | node has `tags` targeting anything in `I` | included |
| 3 | any ancestor of node, or its `page` target, is excluded by 1 | excluded |
| 4 | any ancestor of node, or its `page` target, is included by 2 | included |
| 5 | otherwise | excluded |

Rule 3 precedes rule 4: exclusion wins wherever both reach.

**One correction applied after the table.** A node with a `link` relationship
crosses only if its target crosses. It has no content of its own, so judging it
by its own relationships would let it carry content whose home is excluded. This
mirrors Logseq's own rule, which carries `[(missing? $ ?b :block/link)]`.

## Retired from v0.1

Both rules existed to compensate for a graph where almost no node had a
relationship to `creative`, leaving exclusion to carry the entire policy. Opt-in
inclusion plus Ethan's reorganisation retires them.

**The `refs` rule.** A node with `refs` targeting an excluded node was itself
excluded, along with its descendants — 397 of 491 nodes, which is to say it *was*
the deny policy in practice. Under opt-in inclusion such a node has no
relationship to `creative` and is excluded by rule 5 anyway.

**The ancestors rule** ([ADR-0004](../adr/0004-exposure-policy-semantics.md)).
Ancestors of an included node crossed too, for legibility. Ancestors of an
included node are now either already included (Ethan associated the node above)
or deliberately not (he associated below it). Retiring it deletes the `orphaned`
concept entirely.

> **Open — needs one explicit yes/no from Ethan.** He approved the precedence
> table, and neither rule appears in it, so this is confirmed by implication
> rather than stated. Retiring `refs` is the only *widening* change in v0.2.

**Residual, judged acceptable:** an included node with `refs` targeting an
excluded node still crosses. What crosses is the relationship — a pointer — not
the target's content, which is withheld independently.

**Also retired:** `denyNodes` as a policy concept. Ethan: the node-id deny list
is an artefact of past-Claude having no exclusion mechanism, so post filtering
had to carry it. Exclusion now takes the same shape as inclusion.

## The boundary

Ethan's word for where filtering happens, and his framing: filtering is one of
two **patterns**, not two competing mechanisms.

1. **Constrain the query** so no excluded node ever crosses out of the Logseq
   process.
2. **Filter after the fact**, semi-transparently, reporting how many results
   were omitted.

His stated ideal: *"Logseq is built on top of a robust query engine, therefore
every call can be predicate filtered to only search the subset of the graph
which is associated with the [given] tag, excluding anything associated with the
[other] tag."*

Which pattern applies is a **partition of calls, not a choice between designs**.
Where a call carries a query, constrain it. Where it does not — roughly half the
thread-api surface accepts no query, and a `pull` walks outward past whatever
`:where` bound it (CLAUDE.md fact 6) — filtering after the fact is the only
option. v0.1 implements only pattern 2; v0.2 adds pattern 1 and demotes 2 to a
backstop.

## Writes

Unchanged from [ADR-0003](../adr/0003-writes-confined-to-a-workspace-root.md).
Writes must land under a node in `workspaceTargets`.

**Settled 2026-08-27:** Claude may not move a node out of the workspace. Both
endpoints of a move must be inside. Ethan's reasoning is not primarily safety —
he wants every node outside the workspace to have been placed by his own
keystrokes, and removal violates that as much as addition does.

## What each v0.1 concept becomes

| v0.1 | v0.2 |
| --- | --- |
| `scope` / `scopeSize` | `included` / `includedCount` |
| `allowTags` / `denyTags` | `inclusionTargets` / `exclusionTargets` |
| `denyNodes` | *gone* — folded into `exclusionTargets` |
| `workspaceRootTag` | `workspaceTargets` |
| `spread(seeds, childIndex)` | `descendantsOf(nodes)`, named for what it computes |
| `childrenOf` / `parentEdges` | a `parent` relationship index only |
| `explicitAllow` / `allowClosure` | `includedByRelationship` / `includedByAncestry` |
| `ancestorContext` / `orphaned` | *gone* — the ancestors rule is retired |
| `refNodes` / the four-part deny | *gone* — the `refs` rule is retired |
| `analyseFind` | `shapeOf` (result shape) + `entitySources`, split apart |
| `stats` | `omissions` — Ethan's word, matching the notice text |
| `TARGETED_OPS` | `OP_TARGETS`, values become lists of argument positions |
| roles (never implemented, RADAR §5) | *gone* — an abstraction the policy never needs |

## Blast radius

Six ADRs; **one superseded** — [0004](../adr/0004-exposure-policy-semantics.md),
exposure policy semantics. [0001](../adr/0001-tag-scoped-exposure-in-a-shared-graph.md)
needs rewording (its "tag-scoped" framing becomes "relationship to a designated
node") but its decision stands. 0002 (the proxy), 0003 (workspace writes), 0005
(lifecycle) and 0006 (closure outside Datalog) are untouched.

`edn.js`, `tv.js` and `upstream.js` — 290 lines of plumbing — are untouched.
`proxy.js` gains one call before forwarding. The policy computation in
`scope.js` *shrinks*: it loses the ancestors block and the deny closure, and
gains one `page` branch.

Disruption in v0.2 comes from three separable sources, and the model is the
smallest of them:

1. the model (mostly deletion from one function),
2. fail-closed filtering (a defect fix owed regardless — RADAR §1),
3. constraining queries (the largest, and additive).

Tests bite hardest: `scope.test.js` and `redact.test.js` are 321 of 758 test
lines and assert the rules being retired.

## Radar sections this closes

§1a, §1b, §1c dissolve — fail-closed defaults plus result-shape normalisation
make them inexpressible rather than fixed. §5 is answered by the model. §9's
clause-injection bullet becomes built. §11a is done by construction.

Untouched and still wanted: §2 (write gate op shapes), §3 (cumulative
counters), §4 (config as a file), §6 (per-session notices), §7 (installability),
§8 (observability), §10 (coverage).

## Open items

1. **Explicit yes/no on retiring the `refs` and ancestors rules.** See above.
2. **Verify `page` reaches in one step.** The query is in this document. Not yet
   run.
3. **Re-measure the graph.** RADAR §11b — every count in this repo predates
   Ethan's reorganisation. Do this before any code moves.
4. **Measure the `refs` widening.** Count nodes both associated with `creative`
   *and* holding `refs` to an excluded node. If non-trivial, the `refs` rule
   earns its way back as rule 1.5 rather than being retired.
5. **Draft the v0.2 doc set** — CONTEXT.md vocabulary, an ADR superseding 0004,
   a revised VIABILITY, a reworded 0001. Then, and only then, rework the code.

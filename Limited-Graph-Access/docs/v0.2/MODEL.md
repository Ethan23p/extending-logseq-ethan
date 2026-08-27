# The v0.2 domain model

**Status: agreed, 2026-08-27.** Ethan approved the precedence table, resolved
the `refs` question (by collapse, below), and settled `create-page`. The
measurements this document asked for have been run; results are inline, each
with the query that produced it. The v0.1 code in `src/` does *not* work this
way yet — where this document and the code disagree, the document is the intent
and the code is the debt. The vocabulary landed in
[CONTEXT.md](../../CONTEXT.md) and the decisions in
[ADR-0007](../adr/0007-inclusion-by-association.md) (policy) and
[ADR-0008](../adr/0008-boundary-is-an-allowlist-partitioned-by-method.md)
(boundary), both 2026-08-27.

Written in Ethan's vocabulary.

---

## Vocabulary discipline

These words are load-bearing. The v0.1 docs use several that are not.

**Use:** node, relationship, directed, origin, target, ancestors, descendants,
graph, traversal, closure, association, included, excluded, crossed.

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

**Cardinality verified 2026-08-27:** 48,385 `parent` datoms over 48,385
distinct origins — exactly one target each.

```
[:find (count ?b) :where [?b :block/parent ?p]]        ; 48385
[:find (count-distinct ?b) :where [?b :block/parent ?p]] ; 48385 — equal ⇒ one each
```

## Association

**Decided by Ethan, 2026-08-27.** `tags`, `refs`, and `link` are all
*association-bearing*: mentioning a concept associates the origin with it, the
same as tagging it, with `link` the strongest form. His framing: *"how could a
node mention a concept and then not be associated with it?"* The policy
therefore tests one derived relationship, **associated-with**, defined as
`tags ∪ refs ∪ link`.

Implementation gets this for free: Logseq's outliner pipeline folds both
`tags` targets and the `link` target into `:block/refs`
(`deps/outliner/.../pipeline.cljs:126-136`, verified in the research pass), so
**reading `:block/refs` alone reads all three**.

**Measured on the reorganised graph, 2026-08-27 — the collapse is currently
free.** No node mentions either designated node without tagging it:

| Designated node | via `tags` | via `refs` |
| --- | --- | --- |
| `creative` (57474) | 42 | 42 |
| `private` (39444) | 22 | 22 |

```
[:find (count ?b) :in $ ?t :where [?b :block/tags ?t]] --inputs '[57474]'
[:find (count ?b) :in $ ?t :where [?b :block/refs ?t]] --inputs '[57474]'
```

*Re-verify by re-running both counts; if `refs` ever exceeds `tags`, the excess
is mention-only association — intended semantics, but worth knowing when it
starts happening.*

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

**`page` verified as a one-step shortcut, 2026-08-27:** 43,741 nodes sit more
than one `parent` step below their `page` target and are still reached by
`page` directly.

```
[:find (count ?b) :where [?b :block/page ?p] [?b :block/parent ?a] [(not= ?p ?a)]]  ; 43741
```

`descendantsOf` and `residentsOf` reach the same nodes in the ordinary case.
**Take the union of both** until they are measured to *agree exactly* (one node
with a broken `parent` chain is on record from v0.1); then drop one as a cost
optimisation, not as a model change.

## Policy

Three configurable sets of nodes, each resolved by title at startup. Sets, not
single nodes — Ethan has narrowed to one each but asked to keep the flexibility.

| Set | Current membership | Purpose |
| --- | --- | --- |
| `inclusionTargets` | the node titled `creative` | association with one of these includes the origin |
| `exclusionTargets` | the node titled `private` | association with one of these excludes the origin |
| `workspaceTargets` | the node titled `Claude's Workspace` | writes must land under one of these |

Each set is widened by `specialisationsOf` — association with a node that
`extends` `creative` counts as association with `creative`.

## Precedence

**Approved by Ethan, 2026-08-27.** First match wins. `I` = `inclusionTargets`
widened by `specialisationsOf`; `X` = `exclusionTargets` likewise.
*Associated* means `tags ∪ refs ∪ link` — see Association above.

| # | Condition | Result |
| --- | --- | --- |
| 1 | node is associated with anything in `X` | excluded |
| 2 | node is associated with anything in `I` | included |
| 3 | any ancestor of node, or its `page` target, is excluded by 1 | excluded |
| 4 | any ancestor of node, or its `page` target, is included by 2 | included |
| 5 | otherwise | excluded |

Rule 3 precedes rule 4: exclusion wins wherever both reach.

**One correction, applied after the table.** A node with a `link` relationship
crosses only if its target crosses. It has no content of its own, so judging it
by its own relationships or ancestry would let it carry content whose home is
excluded. This mirrors Logseq's own rule, which carries
`[(missing? $ ?b :block/link)]`.

Two consequences of the collapse worth keeping in view:

- A node that mentions `[[private]]` inside otherwise-included content is
  excluded — rule 1 still precedes rule 2. Useful as assurance; worth knowing
  while writing.
- Association with a node excluded merely by rule 5 spreads nothing. Only the
  designated sets propagate. This is the one place the collapse reaches *less*
  far than v0.1's refs rule did, and it is intended: exclusion takes the same
  shape as inclusion.

## Retired from v0.1

Both v0.1 rules existed to compensate for a graph where almost no node was
associated with `creative`, leaving exclusion to carry the entire policy.
Opt-in inclusion plus Ethan's reorganisation retires them.

**The `refs` deny rule — resolved by collapse, not retirement.** v0.1 excluded
any node with `refs` targeting an excluded node (397 of 491 nodes — it *was*
the deny policy in practice). v0.2 goes the other way: `refs` is association,
feeding rules 1 *and* 2 symmetrically. Decided by Ethan 2026-08-27; measured
free on today's graph (see Association).

**The ancestors rule** ([ADR-0004](../adr/0004-exposure-policy-semantics.md)).
Ancestors of an included node crossed too, for legibility. They are now either
already included (Ethan associated the node above) or deliberately not (he
associated below it). Retiring it deletes the `orphaned` concept entirely.

**Also retired:** `denyNodes` as a policy concept. The node-id deny list was an
artefact of past-Claude having no exclusion mechanism; exclusion now takes the
same shape as inclusion.

## The boundary

Ethan's word for where filtering happens, and his framing: filtering is one of
two **patterns**, not two competing mechanisms.

1. **Constrain the query** so no excluded node ever crosses out of the Logseq
   process.
2. **Filter after the fact**, semi-transparently, reporting how many results
   were omitted.

Which pattern applies is a **partition of calls, not a choice between designs**.
The 2026-08-27 source survey settled the partition per method:

| Method | Pattern | Why |
| --- | --- | --- |
| `q` | **1**, with 2 as backstop | query form sits at a fixed arg position; append ground-value `:where` clauses referencing pre-resolved node ids; never touch `:in` (arity must match inputs). Reject map-form queries and `_`-prefixed reverse attributes in pull specs. |
| `pull` | **2, mandatorily** | the server post-processes every pull through `with-parent`, which re-pulls every `refs` target with a full `[*]` selector *after* our selector is honoured. Selector rewriting can never suffice. |
| `cli-list-*`, `get-block-refs`, `get-block-parents` | **2** | no query position exists. |
| everything else | **refused** | the read surface becomes an **allowlist** of the methods above — the CLI never calls `datoms`, `transact`, `get-blocks`, or `search-blocks`, so default-deny costs no capability and closes the forwarded-by-default hole. |

v0.1 implements only pattern 2, behind a denylist. v0.2 adds pattern 1, flips
the method default to refuse-unknown, and demotes pattern 2 to a backstop
everywhere a query exists.

## Writes

Writes must land under a node in `workspaceTargets`
([ADR-0003](../adr/0003-writes-confined-to-a-workspace-root.md)). The one
admitted method is `apply-outliner-ops`, gated **op by op**; the op vocabulary
and target positions are verified against `deps/outliner/.../op.cljs`
(2026-08-27 survey). Targets are uuids, not entity ids — the gate resolves them
through its own read channel.

The call is `[repo, ops, opts]`; `ops` is a list of `[name, args]` pairs. Every
op below was **captured from the CLI on 2026-08-27** and kept as a fixture
(`test/fixtures/outliner-ops.json`), so the positions are evidence and not
inference. Eight ops arise from ordinary use; v0.1 named four.

| Op | Endpoints checked |
| --- | --- |
| `save-block` | the block's own uuid — arg 0 is a **map**, `{:block/uuid, :block/title}`, not a uuid |
| `insert-blocks` | destination (arg 1) |
| `move-blocks` | **both** — sources (arg 0, a list) and destination (arg 1) |
| `delete-blocks` | targets (arg 0, a list) |
| `batch-set-property`, `batch-remove-property` | targets (arg 0, a list). **Tagging is one of these** — `--update-tags` sets `:block/tags` with the tag's entity id as the value |
| `delete-page` | target (arg 0, a **bare uuid**, not a list — the one op shaped this way) |
| `:transact`, `:batch-import-edn` | **denied by name** — raw tx-data and bulk import are escape hatches inside the admitted method; a gate that admits the method without denying these ops is bypassable |
| `create-page` | **refused** — settled below. It also creates tags (`{:class? true}`), so Claude applies existing tags but creates none |
| anything unrecognised | refused |

`OP_TARGETS` therefore holds *lists* of argument positions and must tolerate a
scalar or a list at each. Nested writes need no special case: a `--blocks-file`
carrying `:block/children` arrives as one `insert-blocks` per node, each
targeting the uuid minted by the call before it.

**Settled 2026-08-27:** Claude may not move a node out of the workspace. Both
endpoints of a move must be inside. Ethan's reasoning is not primarily safety —
he wants every node outside the workspace to have been placed by his own
keystrokes, and removal violates that as much as addition does.

**Settled 2026-08-27:** `create-page` stays refused. A new top-level node has
no `parent`, so the workspace rule can never admit it — and Ethan finds the
consequence tidy: everything Claude writes is a descendant of `Claude's
Workspace`, no exceptions.

## What each v0.1 concept becomes

| v0.1 | v0.2 |
| --- | --- |
| `scope` / `scopeSize` | `included` / `includedCount` |
| `allowTags` / `denyTags` | `inclusionTargets` / `exclusionTargets` |
| `denyNodes` | *gone* — folded into `exclusionTargets` |
| `workspaceRootTag` | `workspaceTargets` |
| `spread(seeds, childIndex)` | `descendantsOf(nodes)`, named for what it computes |
| `childrenOf` / `parentEdges` | a `parent` relationship index only |
| `explicitAllow` / `allowClosure` | `includedByAssociation` / `includedByAncestry` |
| `ancestorContext` / `orphaned` | *gone* — the ancestors rule is retired |
| `refNodes` / the four-part deny | *gone* — `refs` is association now, not a deny channel |
| `analyseFind` | `shapeOf` (result shape) + `entitySources`, split apart |
| `stats` | `omissions` — Ethan's word, matching the notice text |
| `TARGETED_OPS` | `OP_TARGETS`, values become lists of argument positions |
| roles (never implemented) | *gone* — an abstraction the policy never needs |

## Blast radius

Checked against the code line by line, 2026-08-26 review pass. The ADRs were
reworked 2026-08-27: 0004 superseded by
[0007](../adr/0007-inclusion-by-association.md), 0002's filtering section amended
by [0008](../adr/0008-boundary-is-an-allowlist-partitioned-by-method.md),
[0001](../adr/0001-access-scoped-by-association-in-a-shared-graph.md) reworded
and renamed. 0003 gained the settled write clarifications; 0005 and 0006 keep
their decisions with pointers repaired.

- **Untouched:** `edn.js`, `tv.js`, `upstream.js` — 290 lines of plumbing,
  exactly — and both `bin/` scripts.
- **Shrinks:** `scope.js` loses the refs-deny machinery and the whole
  ancestors/orphaned block, gains the `page` branch (~8 lines) and one changed
  query string (`:block/tags` → `:block/refs`); lands near 140 lines from 205.
- **Gains:** `proxy.js` — the pattern-1 rewrite call (the slot is between scope
  computation and forwarding; the transit plumbing already round-trips query
  edits), the allowlist flip, and the notice-counter reset.
- **Rewritten:** the row-analysis half of `redact.js`, condemned by the
  fail-closed decision (RADAR §1) independently of the model. The pull-map
  redactor half survives as the pattern-2 backstop.
- **Fixed:** `writes.js` — done 2026-08-27. `OP_TARGETS` index lists, a
  transit-map uuid extractor for `save-block`, three ops added, and a
  `REFUSED_OPS` table naming `:transact` and `:batch-import-edn` rather than
  leaving them to unrecognised-op fail-closed. The estimate above said ~5 lines
  and held for the mechanism; the fixtures then found the missing ops.
- **Tests:** ~321 lines condemned in `scope.test.js`/`redact.test.js` plus
  ~50 in `parity.test.js`; the write and integration suites survive nearly
  whole and need additions, not deletions.

Disruption comes from three separable sources, and the model is the smallest:
the model (mostly deletion), fail-closed filtering (owed regardless), and
constraining queries (the largest, and additive).

## Radar sections this closes

§1a–§1c dissolve — fail-closed defaults plus result-shape normalisation make
them inexpressible rather than fixed. §5 is answered by the model. §9's
clause-injection bullet becomes built. §11 is resolved — the graph was
re-measured 2026-08-27 and the numbers above are the new baseline.

Untouched and still wanted: §4 (config as a file), §6 (per-session notices),
§7 (installability), §8 (observability), §10 (coverage — thinner now, since
§2's fixture-driven tests took the write half of it).

## Open items

None. **v0.2 is complete as of 2026-08-27** — the ADR rework, the write
fixtures, and then the code in the agreed order: allowlist flip, scope surgery,
redact rewrite, write gate, clause injection.

Injection landed as a **collection binding** rather than a spliced predicate:
`[?b ...]` appended to `:in` with the included ids as an input, so the engine
unifies against the set instead of filtering afterwards. The query analysis both
patterns depend on moved to `src/query.js`, since the injector and the redactor
have to agree about what a variable *is* — a disagreement there is either a leak
or a blank result.

What is left is v0.3, gathered in [../v0.3/SCOPE.md](../v0.3/SCOPE.md).

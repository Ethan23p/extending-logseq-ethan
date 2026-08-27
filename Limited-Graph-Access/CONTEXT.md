# Logseq-Tooling

Tooling built against Ethan's local Logseq DB graph (`Logseq-DB-Aurelius`).

This glossary is a **working agreement**, not a discovery. Logseq DB overloads
one attribute across several jobs and its UI vocabulary does not match its
storage vocabulary, so terms here are chosen for usefulness and revised when a
better model turns up. Claims marked _(verified)_ were checked by query against
the live graph or by reading the source; anything unmarked is a naming choice.

Two layers live here. **Substrate** and **Edges** describe Logseq DB as it
actually is — verified, and true whatever gets built on top. **Exposure** names
the thing being designed, which is still being validated; those terms are the
ones likely to change.

## Language

### Substrate

**Node**:
The atomic unit. Everything is one — what the UI calls a page, a block, or a
tag is a node. Takes precedence over all three.
_Avoid_: Block, page, entity, item — unless the distinction is the actual point.

**Graph**:
The whole node set and the edges between them. Takes precedence over "tree":
link nodes let one node appear under many parents, so the containment structure
is not a tree. _(verified: 481 link nodes in the graph)_

**Role**:
What a node *is* — Page, Tag, Task, Journal, Property. Logseq stores this in
the same attribute as ordinary tags: a node's role is just a system node tagged
onto it. There is no separate type field. This is the main source of confusion
in the whole model. _(verified: `Mental Health Diary` is tagged `Page`;
`creative` is tagged `Tag`)_

### Edges

**Tagged-with**:
The `:block/tags` edge, node → node. Any node may be tagged; only a node
holding the Tag role may be tagged *with*. _(verified: all 30 distinct
tag-values in the graph are themselves tagged `Tag`)_

**Tag**:
A node holding the Tag role — i.e. one eligible to sit on the receiving end of
tagged-with. Reserve the bare word for this; say "tagged-with" for the edge.

**Extends**:
`:logseq.property.class/extends`, tag → tag. The only inheritance in Logseq DB.
A query for a tag also matches nodes tagged with any tag extending it.
Inheritance runs *between tags only* — never down a hierarchy edge, never from
a page to the nodes on it. _(verified in source: the shipped `between` rule
must make the page hop explicitly)_

**Parent**:
`:block/parent`, stored on the **child**, pointing up, exactly one per node.
_(verified)_ Reserve this word for the stored edge only.

**Ancestors / Descendants**:
The transitive closures of parent, upward and downward. Derived, not stored;
Logseq ships a recursive rule that computes them. Use these words whenever
reachability rather than the single edge is meant.

**Page-of**:
`:block/page`, node → the page node it lives on. Cardinality **one** — a node
belongs to exactly one page. In practice it is a materialized shortcut to the
top of the parent chain, not a second hierarchy. _(verified: 47,741 of 47,742
nodes have page-of among their ancestors; the one exception has a broken parent
chain)_

**Link node**:
A node carrying `:block/link` → another node. The mechanism behind embeds:
the link node lives on the *displaying* page with an **empty title**, while the
real content stays on its own single page. So an embedded node is one entity
plus proxies, not one entity on several pages. _(verified: node 6019 on
"Dec 19th, 2024", empty title, links to node 3613 on "Managed Tasks, Weekly")_
Consequence: filtering on content alone passes a link node through, because
there is no content to inspect.

**Reference**:
The `:block/refs` edge. A superset of tagged-with: tagging creates a ref, and
`[[bracket links]]` in a node's body create more. So a ref may mean "is a" or
merely "mentions", and the two are indistinguishable in `:block/refs` alone.
_(verified on node 57452: tagged-with `[creative]`, refs `[Tags, Building Out
my Workflow, creative]`)_

**Linked reference**:
A stored reference read backwards — what the UI shows as backlinks. Exact and
queryable.

**Unlinked reference**:
Not an edge and not stored. A full-text search for a node's title, keeping only
hits that *lack* a reference edge to it, recomputed at display time.
_(verified: `src/main/frontend/worker/db_core.cljs:1077`)_ Consequence: nothing
edge-based can filter it.

**Hub node**:
A node used as a shared link target to gather scattered content by reference
rather than containment — e.g. `Mental Health Diary`, whose entries mostly live
in journals pointing at it. Its descendants and its linked references are two
different sets, and neither inherits anything from it. A usage pattern, not a
Logseq concept.

### Exposure

These terms name the thing being designed. Unlike the two sections above, they
are **provisional** — the design is at idea-validation stage, so expect them to
move. See [docs/VIABILITY.md](docs/VIABILITY.md).

**Exposure**:
Whether a node's content may be read by an AI agent. A verdict produced by
policy, not a thing stored on the node.
_Avoid_: Permission, access, visibility, public/private — all imply a Logseq
feature that does not exist. Logseq DB has no access-control layer at all.

**Exposed / Withheld**:
The two exposure verdicts. Withheld is the default, so an untagged node is
withheld by omission rather than by any rule.

**Allow policy**:
The generous rule that exposes nodes. Loose on purpose, so it actually gets
used: the intent is that tagging is a habit Ethan keeps, not a chore.

**Deny policy**:
The narrow rule that withholds nodes the allow policy would otherwise catch.
It exists for one situation — personal content sitting *underneath* an exposed
node — not as a second security layer. Withheld-by-default already covers
everything nobody tagged.

**Seed**:
A node that directly satisfies the allow policy — the one Ethan actually
tagged. Distinct from the nodes exposed *because of* it.

**Scope**:
The node set a seed exposes: the seed and its descendants, plus enough of its
ancestors to make it legible. A seed's siblings are not in scope.
_Avoid_: Subtree — scope reaches upward as well as down.

**Redaction**:
Dropping withheld nodes from a result after the fact, by testing each returned
node's `:db/id` against the scope. Works on any result regardless of how it was
requested, which is why it is the primary mechanism rather than a backstop.
_Avoid_: Filtering — too vague; say redaction or clause injection.

**Clause injection**:
Compiling the allow policy into a query's `:where` so withheld nodes are never
retrieved. Available only where a query exists — `logseq query` and `search`,
not `show` or `list`. An optimisation over redaction, never a replacement.
_Avoid_: Predicate — in Datalog that word means a specific kind of `:where`
clause, which invites confusion with the policy itself.

**Escape**:
Withheld content reaching a result despite a correctly scoped `:where` clause.
Reverse-pulls (`:block/_page`, `:block/_parent`) are the known case: `pull`
walks edges `:where` never constrained. This is a **correctness** problem
before it is a privacy one — the query returns nodes it was never asked for —
and it is the reason redaction, not clause injection, is the primary
mechanism.

**Withholding notice**:
The declaration that filtering occurred and how many nodes it removed — never
which. This is what makes filtering *semi-transparent* rather than invisible:
without it an agent reads an empty result as "this does not exist" and asserts
that to Ethan.

**Guardrail**:
A measure a cooperating agent will not trip over but a determined one could
step around. Short of patching Logseq, everything available is a guardrail
rather than a sandbox. This is the accepted posture for now, not a compromise
to apologise for — the design target is that scoped access is the *easiest*
path for Claude, not the only one.
_Avoid_: Sandbox, enforcement, boundary — they promise more than any of these
mechanisms deliver.

**Workspace root**:
The single node under which all agent writes must land: the tag `Claude's
Workspace`. Logseq DB has no namespaces — verified: zero page names contain
`/` — so membership is `:block/tags` plus descent, never a path prefix on a
name.

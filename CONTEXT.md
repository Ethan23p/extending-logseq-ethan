# Logseq-Tooling

Tooling built against Ethan's local Logseq DB graph (`Logseq-DB-Aurelius`).

This glossary is a **working agreement**, not a discovery. Logseq DB overloads
one attribute across several jobs and its UI vocabulary does not match its
storage vocabulary, so terms here are chosen for usefulness and revised when a
better model turns up. Claims marked _(verified)_ were checked by query against
the live graph or by reading the source; anything unmarked is a naming choice.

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

These terms name the boundary being built. Settled as of 2026-08-23; see
[ADR-0002](docs/adr/0002-scoped-cli-wrapper.md).

**Exposure**:
Whether a node's content may be read by an AI agent. A verdict produced by
policy, not a thing stored on the node.
_Avoid_: Permission, access, visibility, public/private — all imply a Logseq
feature that does not exist. Logseq DB has no access-control layer at all.

**Exposed / Withheld**:
The two exposure verdicts. Withheld is the default.

**Allow policy**:
The generous rule that exposes nodes. Loose on purpose, so it actually gets used.

**Deny policy**:
The strict rule that withholds nodes regardless of the allow policy. Deny beats
allow. Narrow and unambiguous on purpose.

**Seed**:
A node that directly satisfies the allow policy — the one Ethan actually
tagged. Distinct from the nodes exposed *because of* it.

**Scope**:
The node set a seed exposes: the seed, its descendants, and the body content of
its ancestors. A seed's siblings are not in scope.
_Avoid_: Subtree — scope reaches upward as well as down.

**Chokepoint**:
`POST /v1/invoke` on the db-worker-node server — the single point every agent
read passes through. _(verified)_ Enforcement is only meaningful there.

**Guardrail**:
An enforcement measure a cooperating agent cannot trip over but a determined
one can step around. Short of patching Logseq, everything available is a
guardrail rather than a sandbox. Always say which is meant.

### The wrapper

**Wrapper**:
The scoped stand-in for the `logseq` CLI. It is *named* `logseq` and placed
earlier on `PATH` than the real binary, so the CLI's own self-documentation
stays literally correct and Claude needs to know nothing.
_Avoid_: Proxy, sidecar — it is neither; it is a short-lived process per call.

**Shim**:
The `PATH` arrangement that makes the wrapper win name resolution. Distinct
from the wrapper itself: the shim is *how* it is reached, the wrapper is *what*
it does.

**Real CLI**:
The genuine `logseq` binary the wrapper delegates to, reached by absolute path.
Never call it "logseq" in prose about this system — that name now means the
wrapper.

**Command allowlist**:
The set of subcommands the wrapper will handle at all. Anything absent is
refused, including anything it cannot fully parse. Refusing is the default;
handling is the exception.

**Allow set / Deny set**:
The node ids each policy selects, including inherited membership down the
parent hierarchy. Neither is the answer on its own — see scope set.

**Scope set**:
`allow set − deny set`, resolved by precedence (explicit beats inherited),
computed once per wrapper invocation. The single source of truth for that
invocation, used twice — as scope predicate and as redactor.
_The whole system in one line: compute this set, then include and exclude by
it._

**Redaction**:
Walking a result and dropping every node whose db/id is absent from the scope
set. The second, independent line of defence: it catches escapes the scope
predicate cannot, notably `pull` traversals that leave the constrained set.
_Avoid_: Filtering — too vague; say predicate or redaction.

**Escape**:
A way for withheld content to reach a result despite a correctly scoped
`:where` clause. Reverse-pulls (`:block/_page`, `:block/_parent`) are the
known case; redaction exists because the list is open-ended.

**Withholding notice**:
The wrapper's declaration, on stderr, that it filtered and how many nodes it
removed — never which. Deliberately not invisible: without it an agent reads an
empty result as "this does not exist" and asserts that to Ethan.

**Workspace root**:
The single node under which all agent writes must land: the tag `Claude's
Workspace` (db/id 182). Logseq DB has no namespaces — verified: zero page names
contain `/` — so membership is `:block/tags` plus descent, never a path prefix
on a name.

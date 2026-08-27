# Limited-Graph-Access: vocabulary

Terms for working on scoped agent access to Ethan's Logseq DB graph
(`Logseq-DB-Aurelius`). This glossary is a **working agreement**, not a
discovery: Logseq DB overloads one attribute across several jobs and its UI
vocabulary does not match its storage vocabulary, so terms here are chosen for
usefulness. Claims marked _(verified)_ were checked by query against the live
graph or by reading the source, with the date where drift matters; anything
unmarked is a naming choice.

Two layers. **Substrate** describes Logseq DB as it actually is — true whatever
gets built on top. **Policy** names the thing being built, per the agreed
[v0.2 model](docs/v0.2/MODEL.md); where the two documents overlap, MODEL.md is
authoritative and this file is the quick reference.

## Substrate

**Node**:
The atomic unit and the *only* entity. What the UI calls a page, a block, or a
tag is a node. _Avoid_: block, page, entity, item — unless the distinction is
the actual point, and then say "role".

**Role**:
What a node *is* in the UI — Page, Tag, Task, Journal, Property. Stored in the
same attribute as ordinary tags: a role is just a system node associated onto
it; there is no type field. _(verified: `Mental Health Diary` is tagged `Page`;
`creative` is tagged `Tag`)_ Useful for reasoning, deliberately absent from the
policy — nothing in it needs to know a node's role.

**Graph**:
The whole node set and the relationships between them. Takes precedence over
"tree": `link` nodes let one node appear under many parents, so containment is
not a tree. _(verified: 481 link nodes, 2026-08-25)_ Where structure matters,
name the relationship and its direction explicitly.

**Relationship**:
A directed, stored, node-to-node attribute. There are exactly six the policy
cares about, written `origin —name→ target`:

| Name | Attribute | Per origin | Meaning |
| --- | --- | --- | --- |
| `tags` | `:block/tags` | many | origin is associated with target |
| `extends` | `:logseq.property.class/extends` | many | origin inherits target's associations |
| `parent` | `:block/parent` | one | origin sits under target |
| `page` | `:block/page` | one | origin belongs to target |
| `refs` | `:block/refs` | many | origin mentions target |
| `link` | `:block/link` | one | origin borrows target's content |

`page` and `parent` are relationship names only, never categories: a node is
never "a page"; a node may have a `page` relationship.
_(cardinality of `parent` verified 2026-08-27: 48,385 origins, one target each)_

**Ancestors / Descendants**:
The transitive closures of `parent`, upward and downward. Derived, not stored.
Use these whenever reachability rather than the single relationship is meant.

**`refs` subsumes `tags` and `link`**:
The outliner pipeline folds `tags` targets and the `link` target into
`:block/refs`, so a `refs` edge may mean "is associated with", "borrows from",
or merely "mentions". _(verified in source and on node 57452)_ v0.1 treated
this as a trap; v0.2 treats it as the point — see **Association** below.

**Extends inheritance**:
The only inheritance in Logseq DB, and it runs between association targets
only — never down a `parent` chain, never from a `page` target to its
residents. _(verified in source: the shipped `between` rule must make the page
hop explicitly)_

**Link node**:
A node carrying `link` — the mechanism behind embeds. It lives on the
displaying node with an **empty title** while the real content stays home, so
an embed is one node plus proxies. _(verified: node 6019)_ Consequence: it has
no content of its own to judge; judge it by its target.

**Linked / unlinked reference**:
A `refs` relationship read backwards is a linked reference (backlinks) — exact
and queryable. An *unlinked* reference is not stored at all: it is a full-text
search recomputed at display time, so nothing relationship-based can filter
it. _(verified: `db_core.cljs:1077`)_

**Hub node**:
A node used as a shared `refs` target to gather scattered content by mention
rather than containment. A usage pattern of Ethan's, not a Logseq concept —
note that under v0.2, mentioning a hub associates the mentioning node with it.

## Policy

Full definitions and precedence live in [MODEL.md](docs/v0.2/MODEL.md); these
are the terms.

**Association** (*associated-with*):
The derived relationship the policy actually tests: `tags ∪ refs ∪ link`.
Mentioning a concept associates the origin with it, the same as tagging it.
Implementation reads `:block/refs` alone, since the other two fold into it.

**Designated node**:
A node the policy resolves by title at startup. Three sets: `inclusionTargets`
(`creative`), `exclusionTargets` (`private`), `workspaceTargets` (`Claude's
Workspace`). Each widened by `specialisationsOf` — association with a node
that `extends` a designated node counts.

**Included / Excluded**:
The two verdicts, produced by the five-rule precedence table in MODEL.md.
Excluded is the default: an untouched node is excluded by omission, not by any
rule. _Avoid_: permission, access, visibility, public/private, exposed,
withheld — the first four imply a Logseq feature that does not exist, the last
two are v0.1 vocabulary.

**Crossed**:
What actually happened to a node in one response: it crossed the boundary or
it did not. Verdicts are policy; crossing is fact.

**The boundary**:
Where filtering happens — the scoping proxy on the db-worker's `/v1/invoke`,
selected via `LOGSEQ_CLI_BASE_URL`. Two patterns, partitioned per method, not
competing designs: **constrain the query** (pattern 1) where a query position
exists, **filter after the fact** (pattern 2) where none does or where the
server expands results past the query (`pull` — see the partition table in
MODEL.md). _Avoid_: filtering, unqualified — say which pattern.

**Omissions**:
The count of results pattern 2 removed — reported, never itemised. The notice
carrying it is what makes filtering *semi-transparent* rather than invisible:
without it an agent reads an empty result as "this does not exist" and asserts
that to Ethan.

**Workspace**:
The nodes under `workspaceTargets` — the only place writes may land, checked
op by op at the boundary. Both endpoints of a move must be inside; new
top-level nodes are refused, so everything Claude writes is a descendant of
`Claude's Workspace`. Logseq DB has no namespaces _(verified: zero node titles
contain `/`)_, so membership is association plus descent, never a name prefix.

**Guardrail**:
A measure a cooperating agent will not trip over but a determined one could
step around. Everything here is a guardrail; the design target is that scoped
access is the *easiest* path for Claude, not the only one. Security hardening
is deliberately deferred. _Avoid_: sandbox, enforcement — they promise more
than these mechanisms deliver.

---
status: accepted
---

# Agent writes are confined to a single workspace root

Claude may only create or modify nodes beneath one designated **workspace
root**. Everything else in the graph is read-only to agents. Ethan's reason is
not primarily safety: he wants every node outside that root to have been placed
by his own keystrokes, and expects to keep that discipline rather than relax it.

Anything Claude produces that belongs elsewhere gets pulled into the sidebar and
moved by hand — a deliberate manual step, not a limitation to be engineered
away.

## Why this is a separate, simpler mechanism

Write limiting is **call-level**: "does this write target something under the
workspace root?" is answerable from the arguments alone, before the call, with
no result filtering. Read scoping needs the whole scope-set-and-redaction
apparatus of [ADR-0002](0002-scoped-cli-wrapper.md); this needs none of it.

Keep the two mechanisms separate. Entangling them would drag write checks into
the read path's complexity for no benefit.

## Consequences

**There are no namespaces in Logseq DB.** Verified: zero page names in the
graph contain `/`. So the workspace root is a single page or tag, and
containment is the parent hierarchy — not a path prefix on a name. Any design
that reasons about `Claude/Something` is wrong about the data model.

**The root is the tag `Claude's Workspace`, db/id 182.** Ethan converted the
existing `Claude-Collaboration-Sandbox` page into a tag on 2026-08-23; verified
carrying `:block/tags [Tag]`. Being a tag rather than a page matters: membership
is `:block/tags`, so a write is legal if its target is tagged `Claude's
Workspace` or descends from something that is.

## The workspace must be readable for this rule to work at all

The CLI resolves `--target-id` with a read before writing, so read scoping and
this rule cannot be designed independently: if the workspace is not in the scope
set, every allowed write fails as `target-not-found` and the gate never runs.
[ADR-0007](0007-inclusion-by-association.md) therefore seeds the included set
with the workspace root by title — the same match this rule uses.

## Two clarifications, settled 2026-08-27

**Both endpoints of a move must be inside.** Claude may not lift a node out of
the workspace any more than it may write outside one. The reason is the one
above: Ethan wants every node outside that root to have been placed by his own
keystrokes, and removal violates that as much as addition does.

**`create-page` stays refused.** A node with no `parent` can never satisfy a rule
about what it descends from, so admitting the operation would mean inventing an
exception to this ADR. Ethan finds the consequence tidy rather than limiting:
everything Claude writes is a descendant of `Claude's Workspace`, without
exception.

The one admitted write method, `apply-outliner-ops`, must be gated **op by op** —
it carries a nested `:transact` op taking raw tx-data, and `:batch-import-edn`.
A gate that admits the method without denying those by name is fully bypassable.
Op vocabulary and target positions are verified in
[v0.2/MODEL.md](../v0.2/MODEL.md).

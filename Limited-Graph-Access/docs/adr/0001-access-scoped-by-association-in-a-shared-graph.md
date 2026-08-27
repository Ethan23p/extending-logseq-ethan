---
status: accepted
---

# Access is scoped by association, within one shared graph

AI agents need read access to Ethan's creative work but must never see his
personal content. We are keeping everything in a single graph
(`Logseq-DB-Aurelius`) and deciding, per node, whether it crosses the boundary —
from that node's **association with a designated node** — rather than splitting
into a "creative" graph and a "personal" graph.

*Reworded 2026-08-27 for v0.2. The decision is unchanged; the vocabulary is.
This ADR previously called the rule "tag-scoped", which named one relationship
where three carry association ([ADR-0007](0007-inclusion-by-association.md)) and
implied a category of node the model does not have. See
[CONTEXT.md](../../CONTEXT.md) for the terms.*

## Considered options

**Two graphs** — rejected by Ethan up front. It forces a filing decision at
write time, breaks relationships across the boundary, and creative and personal
material are genuinely interleaved (the same journal entry holds both).

**One graph, crossing derived from association** — chosen. Filing stays fluid;
the boundary is computed at read time from an inclusion policy and an exclusion
policy.

## Consequences

Logseq DB has no access-control layer of any kind — no ACLs in the schema, no
hook in `cli.edn`, no filter in the db-worker. `thread-api/q` is a bare
Datascript `d/q` over the whole database. So this decision commits us to
computing the boundary ourselves, outside Logseq. *Where* that happens is
[ADR-0002](0002-scoped-cli-wrapper.md); a 2026-08-27 survey of the Logseq source
confirmed there is no zero-fork alternative to that answer. See
[tag-scoped-graph-access.md](../research/tag-scoped-graph-access.md).

It also means the boundary is only ever as good as the associations Ethan makes.
A node associated with nothing is excluded, which is the safe direction; a node
wrongly associated with `creative` is included, which is not. Exclusion
([ADR-0007](0007-inclusion-by-association.md)) exists to bound that one failure —
not as a general second layer.

**This is a guardrail, not a sandbox.** The aim is that scoped access is the
easiest path for a cooperating agent, not that an adversarial one is contained.
The deferred list in [VIABILITY.md](../VIABILITY.md) says what that buys and what
it costs.

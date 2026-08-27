---
status: accepted
---

# Tag-scoped exposure within one shared graph

AI agents need read access to Ethan's creative work but must never see his
personal content. We are keeping everything in a single graph
(`Logseq-DB-Aurelius`) and deciding exposure per node from tags, rather than
splitting into a "creative" graph and a "personal" graph.

## Considered options

**Two graphs** — rejected by Ethan up front. It forces a filing decision at
write time, breaks links across the boundary, and creative and personal
material are genuinely interleaved (the same journal entry holds both).

**One graph, exposure derived from tags** — chosen. Filing stays fluid; the
boundary is computed at read time from an allow policy and a deny policy.

## Consequences

Logseq DB has no access-control layer of any kind — no ACLs in the schema, no
hook in `cli.edn`, no filter in the db-worker. `thread-api/q` is a bare
Datascript `d/q` over the whole database. So this decision commits us to
computing exposure ourselves, outside Logseq. *Where* that happens is
[ADR-0002](0002-scoped-cli-wrapper.md), and is still open. See
[tag-scoped-graph-access.md](../research/tag-scoped-graph-access.md).

It also means exposure is only ever as good as the tagging. A node nobody
tagged is withheld, which is the safe direction; a node wrongly tagged is
exposed, which is not. The deny policy
([ADR-0004](0004-exposure-policy-semantics.md)) exists to bound that one
failure — not as a general second layer.

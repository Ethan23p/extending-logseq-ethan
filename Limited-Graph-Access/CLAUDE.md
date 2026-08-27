# Limited-Graph-Access

Giving AI agents access to only the creative parts of Ethan's Logseq graph. A
scoping proxy in front of the db-worker, plus two Claude Code hooks.

Workspace-wide Logseq facts — CLI behaviour, graph names, hard-won gotchas —
live in the [root CLAUDE.md](../CLAUDE.md), not here. This file covers only this
project.

## Status: mid-transition, v0.1 to v0.2

**The code does not match the intended model.** Read
[docs/v0.2/MODEL.md](docs/v0.2/MODEL.md) first — it is the agreed target. `src/`
is v0.1 and works differently.

Ethan reworked the domain model on 2026-08-27. The short version: there is one
entity (node) and six directed relationships; inclusion and exclusion are both
expressed as a `tags` relationship to a designated node; the `refs` rule and the
ancestor-legibility rule are retired; "tree", "page-as-a-thing" and "tag-as-a-verb"
are out of the vocabulary. The precedence table in MODEL.md is approved.

**Sequence agreed with Ethan, in order:**

1. Re-measure the graph — every count in this repo predates his reorganisation.
2. Draft the v0.2 doc set: CONTEXT.md vocabulary, an ADR superseding 0004, a
   revised VIABILITY, a reworded 0001.
3. Then rework the code.

Do not start on 3. Do not patch v0.1 defects that v0.2 dissolves — see the
"Radar sections this closes" section of MODEL.md for which ones those are.

## What is true of the code today (v0.1)

Built and the suite is green as of 2026-08-26 — 27 unit tests, 49 total. But a
review pass that same day found three confirmed redaction holes and two
write-gate defects the tests do not cover, and the graph is not yet organised
around `#creative`.

**[docs/RADAR.md](docs/RADAR.md) is the standing list of rough edges.** Read §11
first: it records that Ethan reorganised the graph after the build, which expires
every count and shape assumption in the rest of the document. Check the radar
before proposing work — §9 lists gaps that are deliberate, not oversights.

Orientation: [docs/VIABILITY.md](docs/VIABILITY.md) for the argument,
[docs/INSTALL.md](docs/INSTALL.md) for wiring, [CONTEXT.md](CONTEXT.md) for v0.1
vocabulary (superseded in part by MODEL.md), [docs/adr/](docs/adr/) for
decisions.

## Posture

*Guardrail, not sandbox.* The target is that scoped access is the easiest path
for a cooperating agent. Security hardening is deliberately deferred — do not
design for an adversarial Claude.

Ethan architects, Claude engineers. He speaks abstractly and expects
interpretive latitude on implementation; taking his abstractions too literally
has cost time. Where a decision is his to make it is usually about policy — what
should cross the boundary — not about mechanism.

## Wiring note

The two hooks are registered by absolute path in Claude Code settings, and this
project moved into a subdirectory on 2026-08-27. The paths are now
`.../Logseq-Tooling/Limited-Graph-Access/bin/ensure-proxy.js` and
`.../report-withheld.js`. If Logseq calls start failing, check that the settings
entries were updated — see [docs/INSTALL.md](docs/INSTALL.md).

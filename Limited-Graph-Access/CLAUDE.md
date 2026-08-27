# Limited-Graph-Access

Giving AI agents access to only the creative parts of Ethan's Logseq graph. A
scoping proxy in front of the db-worker, plus two Claude Code hooks.

Workspace-wide Logseq facts — CLI behaviour, graph names, hard-won gotchas —
live in the [root CLAUDE.md](../CLAUDE.md), not here. This file covers only
this project.

## Status: v0.2 agreed and documented; code is still v0.1

**The code does not match the intended model.** Read
[docs/v0.2/MODEL.md](docs/v0.2/MODEL.md) first — it is the agreed target,
approved by Ethan on 2026-08-27 with the open questions resolved:

- **Association collapse:** `tags`, `refs`, and `link` are all
  association-bearing; the policy tests their union, which storage folds into
  `:block/refs` anyway. Measured free on today's graph.
- **`create-page` stays refused:** everything Claude writes is a descendant of
  `Claude's Workspace`, no exceptions. Both endpoints of a move must be
  inside.
- **The read surface becomes an allowlist** (default-deny), `q` gains
  pattern-1 clause injection, and post-filtering demotes to a backstop —
  except for `pull`, where the server's own result expansion makes
  post-filtering mandatory forever.

The graph was re-measured 2026-08-27 (post-reorganisation baseline is in
MODEL.md, each count with its query), and the non-ADR docs were rewritten to
the v0.2 model the same day.

The ADRs were reworked on 2026-08-27 and the record is now current: **0007**
carries the policy (superseding 0004, which is kept as a marked record) and
**0008** the boundary — allowlist, per-method partition, fail-closed. 0001 was
reworded and renamed off "tag-scoped"; 0003 absorbed the settled write
clarifications; 0002, 0005 and 0006 keep their decisions with pointers repaired.

**Remaining sequence, in order:**

1. **Capture real `apply-outliner-ops` payloads** as fixtures on a scratch
   graph (RADAR §2) — before touching `writes.js`.
2. **Rework the code**, in this order: allowlist flip (RADAR §12, cheapest
   fail-closed win), scope surgery, redact rewrite, write-gate fixes,
   pattern-1 injection. Per-module verdicts are in MODEL.md's blast radius.

Do not patch v0.1 defects that v0.2 dissolves — see "Radar sections this
closes" in MODEL.md for which ones those are.

## What is true of the code today (v0.1)

Built, suite green as of 2026-08-26 (27 unit tests, 49 total) — but the review
passes found redaction holes, two write-gate defects, and a
forwarded-by-default read surface that the tests do not cover.
**[docs/RADAR.md](docs/RADAR.md) is the standing list**; closed sections are
marked rather than deleted, and §12–§13 are new as of 2026-08-27. Check the
radar before proposing work — §9 lists gaps that are deliberate, not
oversights.

Orientation: [docs/VIABILITY.md](docs/VIABILITY.md) for the argument (why the
proxy, what was measured, what was ruled out), [CONTEXT.md](CONTEXT.md) for
vocabulary, [docs/INSTALL.md](docs/INSTALL.md) for wiring,
[docs/adr/](docs/adr/) for decisions,
[docs/research/](docs/research/tag-scoped-graph-access.md) for the
primary-source evidence record (kept as written; its §7 corrects its §1.3).

## Posture

*Guardrail, not sandbox.* The target is that scoped access is the easiest path
for a cooperating agent. Security hardening is deliberately deferred — do not
design for an adversarial Claude.

The project's values, from Ethan: **elegance, extensibility, and good UX for
both the User and Claude.** Prefer the change that deletes a concept over the
one that adds a case; prefer making the correct path the easy path over
blocking the wrong one.

Ethan architects, Claude engineers. He speaks abstractly and expects
interpretive latitude on implementation; taking his abstractions too literally
has cost time. Where a decision is his to make it is usually about policy —
what should cross the boundary — not about mechanism.

## Wiring note

The two hooks are registered by absolute path in Claude Code settings, and this
project moved into a subdirectory on 2026-08-27. The paths are now
`.../Logseq-Tooling/Limited-Graph-Access/bin/ensure-proxy.js` and
`.../report-withheld.js`. If Logseq calls start failing, check that the
settings entries were updated — see [docs/INSTALL.md](docs/INSTALL.md).

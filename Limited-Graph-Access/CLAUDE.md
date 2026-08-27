# Limited-Graph-Access

Giving AI agents access to only the creative parts of Ethan's Logseq graph. A
scoping proxy in front of the db-worker, plus two Claude Code hooks.

Workspace-wide Logseq facts — CLI behaviour, graph names, hard-won gotchas —
live in the [root CLAUDE.md](../CLAUDE.md), not here. This file covers only
this project.

## Status: v0.2 complete

Read [docs/v0.2/MODEL.md](docs/v0.2/MODEL.md) first — it is the agreed model,
approved by Ethan on 2026-08-27, and the code now matches it. The resolved
questions:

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

**Done 2026-08-27**, in the agreed order: the ADR rework; write fixtures
captured on a scratch graph; then allowlist flip (§12), scope surgery, redact
rewrite (§1), write gate (§2).

**Next is v0.3**, gathered in [docs/v0.3/SCOPE.md](docs/v0.3/SCOPE.md) — the
themes are ratified in outline, the ordering is not. The config file is the
most-wanted; observability is the one that makes the next defect cheap.

## What is true of the code today

Suite green at 98 tests (from 49), verified end to end against the live graph on
2026-08-27: 333 nodes included of 50,297; all eight write ops exercised in both
directions inside and outside `Claude's Workspace`.

Both filtering patterns are live and do different jobs. **Pattern 1** constrains
`q` before it runs — a collection binding `[?b ...]` on every entity variable,
with the included ids as an input — which is the only thing that can make an
aggregate correct, since a `count` leaves no row to drop. **Pattern 2** judges
the result on the way back and fails closed; it is the whole mechanism for
`pull` and the `cli-list-*` family, permanently, because the server expands pull
results past the request's selector (root CLAUDE.md fact 13). The query analysis
they share lives in `src/query.js` — they must agree about what a variable *is*,
and a disagreement is either a leak or a blank result.

The read surface is a default-deny allowlist. Writes are gated op-by-op against
the workspace closure.

**Run the real thing before believing the suite.** Three defects this project
has shipped were invisible to a green test run, and each had the same shape: a
stand-in more permissive than the dependency it replaced (RADAR §2d is the
clearest). `tools/capture-ops.js` puts a transparent logging proxy in front of
the db-worker and is the fastest way to see what the CLI actually sends.

**Rehearse before handing it to someone.** §15 was found by walking through a
test run as a user rather than as the author, and it is invisible to the suite by
construction — the notice channel is a side effect no assertion about a result
can see. [docs/TESTRUN.md](docs/TESTRUN.md) is that walkthrough, written down.

**[docs/RADAR.md](docs/RADAR.md) is the standing list**; closed sections are
marked rather than deleted. Check it before proposing work — §9 lists gaps that
are deliberate, not oversights.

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

**The proxy is not wired into any session that develops it, and should not be.**
`LOGSEQ_CLI_BASE_URL` applies to everything inheriting the environment, so a
global setting would scope the sessions that need the unscoped view to check the
scoped one against. Work in this repo talks to the graph directly.

The one place it *is* wired is the testbed —
`E:\Hume General\Scoped-Graph-Testbed\.claude\settings.json`, all three pieces,
absolute paths — for the protocol in [docs/TESTRUN.md](docs/TESTRUN.md).
`node tools/snapshot.js <settings.json>` reports whether a given settings file
carries the env var, both hooks, and paths that still resolve. Checking rather
than assuming is the point: this file claimed for a day that the hooks were
registered when nothing had them, which is indistinguishable from working until
an agent is quietly misled.

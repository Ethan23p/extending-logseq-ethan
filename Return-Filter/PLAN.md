# Return-Filter

Gating an AI agent's view of the Logseq graph by filtering what comes back,
not by constraining what goes in.

## The mechanism

One filter on the CLI's return channel. Input is unfettered — every command,
every flag, every composition works unchanged.

**State.** One set: the allowed ids. Derived from the tag closure
(`#creative` minus `#private`, inherited down `:block/parent`), computed once
and cached. Measured at ~1.9s fetch plus <1ms closure.

**Three dispositions, decided by what the return carries — not by which
command ran.**

| return carries | disposition |
|---|---|
| identity | filter by membership, redact the rest |
| only numbers | pass |
| graph text without identity | refuse; ask for it id-shaped |

This is exhaustive because `show`, `search` and `list` are id-shaped by
construction. Only `query` can reach rows two or three, and only on request.

**Filtering is line-oriented and default-deny.** Every human rendering places
an exact `db/id` at a fixed position — the prefix of a `show` tree line, the
first column of a `list`/`search` table. One line test covers all three
renderings. A line survives only if it carries an allowed id or matches a
known structural shape (header, `Count:`, blank). Everything else is redacted.

That orientation is the whole durability argument: when a Logseq release
changes a rendering, the cost is over-redaction — visible and annoying — never
a silent leak.

**Redact, don't remove.** The id, the indentation and the tree glyphs survive.
A graph with visible holes produces accurate reasoning and a question; a graph
that silently appears smaller produces confident wrong answers.

**Coupling surface: one fact.** Ids lead rendered lines. That is everything
the filter knows about Logseq.

## Position

The interception point already exists. `~/bin/logseq` is a two-line
pass-through shim, first on the Git Bash PATH since May. It becomes the filter.

Two gaps to close:

1. **PowerShell bypasses it.** `C:\Users\Ethan\bin` is not on the Windows PATH;
   PowerShell resolves `logseq` straight to `WindowsApps\logseq.cmd`. Fix: add
   a `logseq.cmd` beside the existing shim (bash has no PATHEXT, PowerShell
   won't run an extensionless script — hence two files), and prepend that
   directory to the Windows PATH ahead of WindowsApps. Same directory, both
   shells, one interception point.
2. **Direct-binary calls.** A `PreToolUse` hook refuses any invocation that
   would route around the shim. Blocking is the only thing hooks can do —
   `PostToolUse` cannot modify or replace tool output, so there is no filter
   position at the harness boundary.

The division is forced, not chosen: the shim can filter but be bypassed; the
hook cannot filter but can refuse.

## Out of scope

- **Writes.** Not returns. A separate mechanism, deliberately not fused with
  this one — fusing them is most of what the previous attempt got wrong.
- **The other two doors.** The db-worker HTTP server and the Electron API on
  12315 go around this entirely. Against drift rather than adversaries,
  filtering the channel the agent actually uses is the job.
- **Calling the real binary by absolute path** outside Claude Code.

## Open decisions

1. **Page titles vs block titles.** Excluded *page* titles may be shown — they
   aren't sensitive, and naming them helps the agent behave well around holes.
   But a block's title *is* its content, so a redacted block must not show it.
   The split is available from the closure (pages carry `:block/name`), so the
   state becomes: allowed ids, plus excluded-page ids mapped to their titles.
2. **Refs to excluded blocks.** With page titles permitted, the inline
   `[[title]]` substitution pass drops out — page refs are fine. A permitted
   block referencing an excluded *block* would still render that block's text
   inline. Narrow; may be acceptable. Measure before deciding.
3. **Cache invalidation.** The allowed set is derived state over a graph edited
   daily. Recompute per invocation costs ~2s on every command; cache it and new
   content is unclassified until refresh — which fails safe, but means today's
   journal is invisible until then. Decide the signal.

## Closed doors

Recorded so they aren't rediscovered as promising.

- **Separate graphs** — ruled out by Ethan.
- **Constraining queries at input** — a scoped `:where` does not bound what
  `pull` returns; reverse-pulls walk outward past any scope.
- **`cli.edn` custom queries as a gate** — they add named queries and govern
  nothing; verified live with a gated config loaded. Also `query`-only.
- **Predicate-filtering every operation** — `show`, `search` and `list` have no
  scope argument to constrain.
- **Proxy at the db-worker transport** — intercepts before rendering, so the
  id-at-line-start property doesn't exist yet and per-method response shapes
  must be modelled instead. More coupling, not less. This is where the deleted
  6,600-line attempt lived.
- **`PostToolUse` as the filter** — cannot modify or replace tool output; by the
  time it runs, the unfiltered result is already in context.
- **Markdown mirror** — read/write asymmetry.

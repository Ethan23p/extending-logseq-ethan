# Bounded-Graph-Access

Bounding an AI agent's view of the Logseq graph by filtering what comes back,
not by constraining what goes in.

## The mechanism

One boundary on the CLI's return channel. Input is unfettered — every command,
every flag, every composition works unchanged.

Reads are judged on the way **out**; writes on the way **in**. Two mechanisms,
one position and one piece of shared state, and they do not interact.

## Reads

**State.** Two sets, from the same closure: `allowed` — `(#creative ∪
workspace) − #private`, inherited down `:block/parent`, computed once and
cached — and `excluded`, the closure of `#private` alone, kept rather than
discarded. Anything outside `allowed` is withheld; `excluded` says which of
two reasons applies. The workspace is included in `allowed` so the agent can
see what it has just written. Measured at ~1.9s fetch plus <1ms closure.

**Association beyond tags.** Three more ways the user ties content to an
included page, each pulling a subtree into `allowed`; `#private` still wins,
and the rules run to a fixed point since each can feed the others.

- *Embeds.* A block whose `:block/link` points at a source renders that
  source's subtree in place, so an embed under included content brings the
  source in. Hosts in the workspace are not followed: the agent writes there,
  and could otherwise embed its way to anything.
- *References.* A block that references an included page — journal notes under
  `[[That Page]]` — joins with its descendants. References to blocks do not
  count, only pages. Every block pulled in this way sits outside the workspace,
  so it was user-authored.
- *Aliases.* An alias stands for its page; the two share a disposition, so a
  reference to either counts.

A tag's own page shares the tag's disposition, so `#Project`'s page — its
schema, and the entry point for the user's overview of everything tagged — is
visible when `project` is included. (`list node --tags project` is the CLI's
equivalent of that overview.)

On Logseq-DB-Aurelius (10/24/26) these took `allowed` from ~5.6k to ~16.9k
nodes, nearly all of it journal notes under references.

Invalidated against `[:find (max ?t) :where [?b :block/updated-at ?t]]`,
compared for **inequality** — a deletion lowers the max.

**Three dispositions, decided by what the return carries — not by which
command ran.**

| return carries | disposition |
|---|---|
| identity | filter by membership, withhold the rest |
| only numbers | pass |
| graph text without identity | decline; ask for it id-shaped |

This is exhaustive because `show`, `search` and `list` are id-shaped by
construction. Only `query` can reach rows two or three, and only on request.

**Filtering is line-oriented and default-deny.** Every human rendering places
an exact `db/id` at a fixed position — the prefix of a `show` tree line, the
first column of a `list`/`search` table. One line test covers all three
renderings. A line survives only if it carries an allowed id or matches a
known structural shape (header, `Count:`, blank). Everything else is withheld.

That orientation is the whole durability argument: when a Logseq release
changes a rendering, the cost is over-withholding — visible and annoying —
never a silent leak.

**Withhold, don't remove.** The id, the indentation and the tree glyphs
survive. A graph with visible holes produces accurate reasoning and a
question; a graph that silently appears smaller produces confident wrong
answers.

**Two withheld dispositions, not one.** Everything outside `allowed` used to
render as a single undifferentiated `[redacted]` — which told the agent
*that* something was missing but not *why*, collapsing "this was simply never
in scope" and "this was deliberately pulled out" into the same signal. An
agent reasoning about the graph can use that difference: a node marked
`[not included]` is just outside the workspace's aperture, unremarkable and
possibly worth asking to have added; a node marked `[excluded]` was put behind
an exclude tag on purpose, and asking about it again is a different kind of
question. So the marker names which applies: `[not included]` for anything
never pulled into `allowed`'s ancestry (the default), `[excluded]` for
anything under the `excludeTags` closure specifically.

An excluded or not-included **page** may be named in its marker — page titles
are names, not sensitive, and naming them helps the agent behave well around
the holes. A withheld **block** may not: a block's title *is* its content.
The closure already separates them, since pages carry `:block/name`.

**One marker per thing worth knowing.** A withheld node tells the agent two
things worth keeping: that a node it was pointed at is withheld, and how much
of a result it cannot see. So a root of `show` is always marked; in a tree, a
withheld node is marked once and its withheld descendants fold into it as a
count, unless something allowed sits beneath them; and flat rows — `search`,
`list`, the Referenced Entities footer — become one tally per section, by
category: `… N not included, M excluded …`. Collapsing only consecutive runs,
the earlier rule, did little on sorted results, where withheld rows
interleave with the rest.

**Coupling surface: one fact.** Ids lead rendered lines. That is everything
the read side of this boundary knows about Logseq.

## Writes

A write cannot be judged on its return — the change has already happened by
the time anything comes back. But a write names its target in argv, which a
read's request never does. So writes are bounded at input, and the boundary
holds by **declining**, never by withholding after the fact: an unverifiable
write does not happen.

This costs no rendering dependency at all. argv arrives already tokenised.

**The rule.** Every id the command names — `--id`, `--uuid`, `--target-id`,
`--target-page` — must resolve inside the workspace subtree. New nodes need no
check: they inherit their position from a target that was already checked.

**Three classes, decided by what the command touches.**

| class | commands | disposition |
|---|---|---|
| content | `upsert block/page/task/asset`, `remove block/page` | bound by target membership |
| vocabulary | `upsert tag/property`, `remove tag/property` | decline |
| graph | `graph create/remove/import/backup` | decline |

Vocabulary writes alter the graph's schema for everything, not just the
workspace, so subtree membership does not bound them and there is nothing to
check against. Graph-level commands are out of scope by construction, and
`graph remove` is catastrophic.

**Check at argv, never deeper.** `apply-outliner-ops` — the CLI's actual write
path — carries `:transact` and `:batch-import-edn` raw escape hatches. None of
them are reachable through argv. Checking at the operation layer means
modelling that whole vocabulary; checking at argv means it does not exist.

## Position

The interception point already exists. `~/bin/logseq` is a two-line
pass-through shim, first on the Git Bash PATH since May. It becomes the
boundary.

Two gaps to close:

1. **PowerShell bypasses it.** `C:\Users\Ethan\bin` is not on the Windows PATH;
   PowerShell resolves `logseq` straight to `WindowsApps\logseq.cmd`. Fix: add
   a `logseq.cmd` beside the existing shim (bash has no PATHEXT, PowerShell
   won't run an extensionless script — hence two files), and prepend that
   directory to the Windows PATH ahead of WindowsApps. Same directory, both
   shells, one interception point.
2. **Direct-binary calls.** A `PreToolUse` hook declines any invocation that
   would route around the shim. Blocking is the only thing hooks can do —
   `PostToolUse` cannot modify or replace tool output, so there is no filter
   position at the harness boundary.

The division is forced, not chosen: the shim can bound reads but be bypassed;
the hook cannot bound reads but can decline a write outright.

The shim therefore has two halves that share only the closure: an argv check
before forwarding, and a line filter after. Neither calls the other.

**Name resolution is the assumption underneath all of it**, and it has a third
gap beyond PowerShell and absolute paths: a shell **alias or function** takes
precedence over PATH outright. One was found on this machine at install time —
a May-era `alias logseq=` in `.bashrc`, added for the same reason as the
original shim — and it defeated the boundary completely in Git Bash while
PowerShell worked, which is exactly how it presented. Neither `which` nor a
non-interactive script can see such a definition; the startup files have to be
read directly. Anything claiming to occupy the interception point has to prove
nothing else already occupies it.

## Out of scope

- **The other two doors.** The db-worker HTTP server and the Electron API on
  12315 go around this entirely. Against drift rather than adversaries,
  bounding the channel the agent actually uses is the job. The `PreToolUse`
  guard denies both by name, which closes the Claude-Code-shaped path to them
  without making the doors themselves in scope — they stay open to anything
  running outside the harness.
- **Calling the real binary by absolute path** outside Claude Code.

## Decided

Both of this section's open decisions were closed on 2026-09-06, after a week of
use. [HANDOFF.md](HANDOFF.md) carries the reasoning and the work they imply.

1. **New free-standing pages — declined, by rule.** `upsert page` can create a
   page with no parent, which is outside every subtree by construction, so the
   membership rule has nothing to test. Declining is right; the work is to
   decline it *explicitly*, with a message that says so.

   Correcting this entry: it used to advise creating pages under a workspace
   node "via `--target-id`, which pages permit". Pages do not permit it —
   `upsert page` takes `--id` and `--page` and has **no target flags at all**
   (verified 2026-09-06 against `logseq upsert page --help`). Treating `--page`
   as a target is why a creation attempt surfaced as a resolution failure.
   *Verify:* `logseq upsert page --help` and read the command options.

2. **Refs to excluded nodes — closed at the closure, not the rendering.** A
   ref to an excluded node that has a name is fine: names are not content. A ref
   to an excluded node whose title *is* its content would render that content
   inline, inside a line carrying an allowed id, which passes the filter
   verbatim. Rather than parse content — a second coupling fact, against this
   design's one — a node that refs such a node is itself excluded. A set
   operation over the ref edge list, symmetric with reference-admission,
   failing by over-withholding.

## Closed doors

Recorded so they aren't rediscovered as promising.

- **Separate graphs** — ruled out by Ethan.
- **Constraining queries at input** — a scoped `:where` does not bound what
  `pull` returns; reverse-pulls walk outward past any scope.
- **`cli.edn` custom queries as a boundary** — they add named queries and
  govern nothing; verified live with a bounded config loaded. Also
  `query`-only.
- **Predicate-filtering every operation** — `show`, `search` and `list` have no
  scope argument to constrain.
- **Proxy at the db-worker transport** — intercepts before rendering, so the
  id-at-line-start property doesn't exist yet and per-method response shapes
  must be modelled instead. More coupling, not less. This is where the deleted
  6,600-line attempt lived.
- **`PostToolUse` as the filter** — cannot modify or replace tool output; by the
  time it runs, the unfiltered result is already in context.
- **Markdown mirror** — read/write asymmetry.
- **Bounding writes at the operation layer** — `apply-outliner-ops` carries raw
  `:transact` and `:batch-import-edn` escape hatches that must then each be
  denied by name. argv never exposes them. Reaching deeper is what turned the
  previous attempt into 6,600 lines.
- **Filtering a write's return** — the change has already happened; there is
  nothing left to protect by the time the return exists.

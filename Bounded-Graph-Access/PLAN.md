# Bounded-Graph-Access

Bounding an AI agent's view of the Logseq graph by filtering what comes back,
not by constraining what goes in.

## The mechanism

One boundary on the CLI's return channel. Input is unfettered — every command,
every flag, every composition works unchanged.

Reads are judged on the way **out**; writes on the way **in**. Two mechanisms,
one position and one piece of shared state, and they do not interact.

## Reads

**State.** Two sets, from the same closure, computed once and cached.

A node is an **anchor** if it (1) carries an include tag, (2) is the workspace
node, or (3) **refs** a node admitted by (1) or (2). `allowed` is every anchor,
every **descendant** of an anchor and every **ancestor** of an anchor, minus
the exclude closure. `excluded` is that exclude closure alone, kept rather than
discarded: anything outside `allowed` is withheld, and `excluded` says which of
two reasons applies. The workspace is in `allowed` so the agent can see what it
has just written.

**Rule (3) is one hop, deliberately.** It reads "refs a node admitted by (1) or
(2)", not "refs an anchor" — a node admitted by reference does not itself admit
its referrers. It exists because the closure descended `:block/parent` only, so
a journal entry *about* an included project — the place these observations
actually get written — sat outside the boundary entirely. Transitivity is
revisitable, not shipped.

**Ancestors are provenance.** `Today > Games > GTA5` is worth more than the
leaf alone. An ancestor is admitted *as* an ancestor: it is not an anchor, so
its other descendants do not follow.

**`:block/refs` is Logseq's own attribute**, stored on the referring node and
pointing at the target — the direction in which the pointer was deliberately
made. What the UI calls Linked References is the reverse index over it. It is
populated by tags and node-typed property values as well as inline `[[…]]`, and
all of those count: the relationship that matters is a deliberate pointer, and
the user of this feature is not adversarial.

The ref edges are dumped flat and closed over in JS, as the parent edges
already are — recursive Datalog rules are ~10x slower for the same answer.
Measured at 8,442 ref edges on the live graph, ~2.6s for the query.

Invalidated against `[:find (max ?t) :where [?b :block/updated-at ?t]]`,
compared for **inequality** — a deletion lowers the max. The cache signature
also carries a schema version, so a change to the closure's *rules* invalidates
sets computed under the old ones rather than trusting them.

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

**Runs collapse within a category, not across it.** Three or more consecutive
flat withheld rows collapse to `… N not included …` or `… N excluded …`; a
category change splits the run rather than blending it, since "12 withheld"
of unstated composition would erase the same distinction the per-row markers
exist to preserve.

**Refs to excluded content are closed at the closure, not the rendering.** A
node refing an excluded node whose title *is* its content is itself excluded,
along with its descendants — that content would otherwise render inline on a
line carrying an allowed id, passing the filter verbatim. Refing an excluded
node that has a **name** is fine, by the same reasoning that lets a withheld
page be named. Like rule (3) this is one hop: a node refing a node withheld by
*this* rule is not itself withheld. It fails by over-withholding, which is the
preferred direction.

**Coupling surface: one fact.** Ids lead rendered lines. That is everything
the read side of this boundary knows about Logseq — and it is why the rule
above lives in the closure. Closing that leak at the rendering would mean
parsing node content and substituting ref text, a second coupling fact against
this design's one, and content parsing is the direction that turned the
previous attempt into 6,600 lines.

**Upstream errors are never masked.** Reads bail on a non-zero exit code before
any filtering, and writes are declined before forwarding. There is no path on
which this boundary swallows or replaces a Logseq error, and a declined write
produces no upstream error because upstream never ran.

## Writes

A write cannot be judged on its return — the change has already happened by
the time anything comes back. But a write names its target in argv, which a
read's request never does. So writes are bounded at input, and the boundary
holds by **declining**, never by withholding after the fact: an unverifiable
write does not happen.

This costs no rendering dependency at all. argv arrives already tokenised.

**The rule.** Every id the command names — `--id`, `--uuid`, `--target-id`,
`--target-uuid`, `--target-page`, `--page` — must resolve inside the workspace
subtree. New nodes need no check: they inherit their position from a target
that was already checked.

Reading is wider than writing, and deliberately so: reference-admitted anchors
and ancestors widen what may be **read** and never what may be **written**. The
write boundary is the workspace subtree and nothing else.

**`upsert page` is the exception, and it needs its own rule.** It has no target
flags at all — only `--id` and `--page` — so on that one command `--page` names
the page being *written*, not a place to write into. An unresolvable `--page`
with no `--id` is therefore a request to create a page, and a page created that
way has no parent: it is outside every subtree by construction. That case is
now declined as a creation attempt. It used to fall out of the generic
resolution branch, reaching the right answer for the wrong reason — which is
exactly why the message could not explain itself.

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

## Errors that teach

The only reader of these messages is an agent with no Logseq fluency and no
knowledge of this package's internals, and a wall it cannot see the shape of is
a wall it will walk into again. So every message names the rule, says where
this command sits relative to it, and gives a command that works. No
editorialising: "declining rather than guessing" tells the reader nothing they
can act on.

Four prefixes, because the prefix is the first thing that says which kind of
wall this is.

| prefix | when |
|---|---|
| `out of bounds:` | resolved fine, sits outside the boundary |
| `unsupported:` | vocabulary and graph-level commands; no boundary can bound these |
| `unknown target:` | the name or uuid does not exist |
| `unfilterable:` | the return came back in a shape that cannot be checked (EDN, identity-free query) |

Every declined write also states that nothing was written, and quotes the
writable boundary back with a working command to reach it.

## Configuration

Config and cache both live in the package's own directory — the one location
that is always known, since `install.sh` already stamps it into both entry
points — and both are gitignored, so a `git pull` upgrade cannot touch either.
Precedence: `BOUNDED_GRAPH_ACCESS_CONFIG`, then `<packageDir>/config.json`,
then the legacy `~/.bounded-graph-access.json`, which is copied forward on
sight with a note on stderr. No watcher is needed: the shim is a fresh process
per invocation, so the file is re-read on every call.

**Profiles** name a posture. `"include": "all"` means everything except the
exclude closure — the unfettered-aside-from-excluding posture, which
`includeTags: []` does *not* express (that yields workspace-only, the
opposite). It is also the cheaper path: no include closure to compute, just the
exclude closure and a not-in test, so `allowed` stays a predicate rather than
every id in the graph.

**The shim never writes its own config.** Claude's shell calls go through the
shim, so a config-writing subcommand would be a lever the agent could pull on
itself. Reading a profile is fine; changing one is a hand-edit.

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

Both of this section's open decisions were closed on 2026-09-06, after a week
of use, and both are now **implemented** — along with reference-admitted
anchors, ancestors, the config move and profiles. [HANDOFF.md](HANDOFF.md)
carries the reasoning; the sections above carry what shipped.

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

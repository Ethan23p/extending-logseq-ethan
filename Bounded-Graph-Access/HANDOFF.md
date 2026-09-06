# Handoff — second work session

**Status: all three work items landed 2026-09-06.** PLAN.md has been amended
and is now the current description; this document is kept for the reasoning
behind the decisions, which PLAN.md states rather than argues. The one
deliberately deferred item — transitivity of rule (3) — is still deferred.

Written 2026-09-06, after a week of living with the installed boundary. Read
[PLAN.md](PLAN.md) first; this document says what changes and why, and PLAN.md
is what gets amended once the work lands.

Nothing here is exploratory, and as of 2026-09-06 nothing here is undecided.
Every decision below is settled with Ethan; the one item at the end is deferred
by choice rather than pending. Start at work item 1.

---

## Vocabulary

One rename, no new nouns. The words already in PLAN.md are sufficient; an
earlier draft of this handoff invented several that turned out to be
restatements of `ancestor` and `descendant`, and they are gone.

| term | meaning |
|---|---|
| **node** | any node in the graph. Not page, not block, not tag — that distinction is Logseq's, and this boundary does not need it. |
| **anchor** | a node in scope in its own right. Replaces **seed** everywhere. |
| **descendant** | a node that declares the given node as an ancestor, recursively. |
| **ancestor** | a node that declares the given node as a descendant, recursively. |
| **included / excluded** | attributes this feature assigns to a node. Exclude takes precedence over include. |

`descendant` and `ancestor` are plain relational terms and carry no implication
about siblings.

## The closure, restated

A node is an **anchor** if it:

1. carries an include tag, or
2. is the workspace node, or
3. **refs** a node admitted by (1) or (2).

In scope: every anchor, every **descendant** of an anchor, every **ancestor**
of an anchor.

Excluded: every node carrying an exclude tag, and its descendants; plus every
node that **refs** an excluded node whose title is its content (see *Refs to
excluded nodes* below). Subtracted last — exclude wins.

**Rule (3) is deliberately not recursive.** It reads "refs a node admitted by
(1) or (2)", not "refs an anchor". A node admitted by reference does not itself
admit its referrers. The journal is tree-shaped enough that one hop is the
useful depth; transitivity is revisitable later, not now.

### Why rule (3) exists

The closure descended `:block/parent` only, so a journal entry like

```
- working on [[Logseq-Interface]] today
    - *rushed writing of notes*
```

was invisible: it is a child of a journal node, not of the project node. Every
observation Ethan writes *about* an included project, in the place he actually
writes it, was outside the boundary. This is the largest of the three items and
lands first.

Ancestors are in scope as provenance — `Today > Games > GTA5` is worth more
than the leaf alone. An ancestor is admitted as an ancestor; it is not an
anchor, so its other descendants do not follow.

### Verified facts underneath it

- `:block/refs` is Logseq's own attribute, stored on the **referring** node and
  pointing at the target. What the Logseq UI calls **Linked References** is the
  reverse index over it. The direction queried here is the direction in which
  the pointer was deliberately made.
  *Verify:* `logseq query --query '[:find ?b ?r :where [?b :block/refs ?r]]'`
  and confirm `?b` is the node whose content carries the ref.
- `:block/refs` is populated by tags and by node-typed property values, not only
  by inline `[[...]]`. **Settled: all of these count.** The relationship that
  matters is "a deliberate pointer Ethan made", and the user of this feature is
  not adversarial and may be trusted.
- Dump the ref edges flat and close over them in JS, as `scope.js` already does
  for `:block/parent`. Recursive Datalog rules are ~10x slower for the same
  answer (CLAUDE.md hard-won fact 10).

### Refs to excluded nodes — closed at the closure, not the rendering

This was PLAN.md Open Decision 2, and rule (3) makes it likelier to matter. The
leak: an in-scope node whose content refs an **excluded node whose title is its
content** renders that node's text inline, inside a line that carries an allowed
id and therefore passes the filter verbatim. A ref to an excluded node that has
a name — `:block/name` is set — is fine by existing decision: names are not
content, and naming the holes helps the agent behave well around them.

There were two places to close it, and the project's own reasoning picks one.

Closing it at the **rendering** means parsing node content and substituting
ref text. That adds a second fact about how Logseq renders, on top of "ids lead
rendered lines" — and PLAN.md's whole durability argument is that the coupling
surface is exactly one fact. Content parsing is also the direction PLAN.md
records as having turned the previous attempt into 6,600 lines.

Closing it at the **closure** means: a node that refs an excluded node whose
title is its content is itself excluded. That is a set operation over the same
ref edge list rule (3) already loads, it knows nothing about rendering, and it
is symmetric with rule (3) — refs admit, refs also withhold, exclude last. It
fails by **over-withholding**, which PLAN.md names as the preferred failure
direction: visible and annoying, never a silent leak.

Taking the closure. One hop, non-recursive, matching rule (3): a node that refs
a node withheld *by this rule* is not itself withheld.

The cost, named: a node mentioning both an included project and an excluded
node goes dark, taking the project mention with it. That is deny-wins working
as specified, and it renders as `[excluded]` rather than vanishing — the agent
sees a hole and can ask about it.

### Change to existing behaviour — confirmed, and desired

Applying the ancestor rule uniformly to *all* anchors means a tag-carrying node
nested inside a tree now pulls its ancestors into scope, which it does not
today. This follows from the provenance argument applied evenly, and one rule is
simpler than two. It widens the current set rather than only adding to it, and
that widening is wanted. Settled 2026-09-06.

---

## Work item 1 — reference-admitted anchors

Touches `src/scope.js` and the cache signature.

- Add a flat `:block/refs` edge dump alongside the existing `:block/parent` one.
- Admit rule (3) in a single pass over tag-and-workspace anchors.
- Add ancestor closure, uniformly for all anchors. Ancestors do not expand.
- Extend the exclude closure with nodes that ref an excluded node whose title is
  its content, then subtract it last as before.
- Cache signature must cover the new shape so an upgrade invalidates.

Tests to pin: a ref-admitted node under an exclude tag stays excluded; a node
that refs a ref-admitted node is *not* admitted; an ancestor's other descendants
are not admitted; a node refing an excluded *named* node stays in scope, while
one refing an excluded node whose title is its content does not; and that second
rule does not cascade to *its* referrers.

Payoff beyond the journal case: `logseq show --page <project>` renders a Linked
References section that the boundary currently blanks almost entirely. With rule
(3) that view becomes the actual answer to "what has Ethan said about this".

---

## Work item 2 — config in the program's home directory, and profiles

The home directory already exists and is already known: `install.sh` stamps the
package path into both entry points.

- **Config** → `<packageDir>/config.json`, added to `.gitignore` so a `git pull`
  upgrade never touches it.
- **Cache** → `<packageDir>/cache.json`, so all mutable state sits in one place.
  Currently `~/.bounded-graph-access-cache.json`.
- **Precedence:** `BOUNDED_GRAPH_ACCESS_CONFIG` → `<packageDir>/config.json` →
  `~/.bounded-graph-access.json` (legacy) → defaults in `src/config.js`.
- **Migration:** legacy config present and new one absent → copy it across and
  say so on stderr. Nothing breaks mid-upgrade.
- `install.sh` writes the new location; `uninstall.sh` removes it.

No watcher is needed. The shim is a fresh process per invocation, so the config
file is already re-read on every call.

### Profiles

```json
{
  "activeProfile": "creative",
  "profiles": {
    "creative": { "include": ["creative"], "exclude": ["private"] },
    "open":     { "include": "all",        "exclude": ["private"] }
  }
}
```

`"include": "all"` means everything except the exclude closure — unfettered
access aside from excluding, which is the posture asked for. It is also cheaper
than the tag path: no include closure to compute, just the exclude closure and a
not-in test.

Note `includeTags: []` does **not** express this today; it yields
workspace-only, the opposite. That is the gap this item closes.

**The shim does not mutate its own config.** Claude's shell calls go through the
shim, so a config-writing subcommand would be a lever the agent can pull on
itself. Reading a profile is fine; changing one is a hand-edit or a separate
script.

---

## Work item 3 — errors that teach, and the free-standing page rule

### The rule every message must satisfy

Name the rule, name where you are relative to it, name the command that works.
Assume no Logseq fluency and no knowledge of this feature's internals. No
editorializing — "declining rather than guessing" comes out.

### Four prefixes, replacing the single `declined —`

| prefix | when |
|---|---|
| `out of bounds:` | resolved fine, sits outside the boundary |
| `unsupported:` | vocabulary and graph-level commands; no boundary can bound these |
| `unknown target:` | the name or uuid does not exist |
| `unfilterable:` | the return came back in a shape that cannot be checked (EDN, identity-free query) |

### The bug that prompted this

Observed: `declined — cannot resolve page "Cog-Graph test review" to an id;
declining rather than guessing.`

Cause, verified against the live CLI:

```
$ logseq upsert page --help
  --id <id>      Page id
  --page <page>  Page name
```

`upsert page` has **no target flags at all** — no `--target-id`, no
`--target-page`. Pages are addressed by id or by name; there is no "create this
page under that node".

`writes.js` lists `--page` in `TARGET_FLAGS` beside `--target-id` and
`--target-page`. On `upsert page`, `--page` names *the node being written*, not
a place to write into. So the boundary tried to resolve the subject as a target,
the name did not exist, and it fell out of the generic resolution branch.

The outcome was correct — a free-standing page has no ancestor and is outside
every subtree, so decline it — but it was reached by accident rather than by
rule, which is precisely why the message could not explain itself. **Make it a
rule:** `upsert page` with no `--id` and an unresolvable `--page` is a creation
attempt, declined explicitly.

Target message shape:

```
out of bounds: `upsert page --page "Cog-Graph test review"` would create a
free-standing page. Pages created this way have no ancestor, so they sit outside
every subtree and the workspace boundary cannot cover them.

Writable boundary: [[Claude's Workspace]] (id <id>) and everything beneath it.
Instead: logseq upsert block --target-page "Claude's Workspace" --content "..."
```

### Two more found in the same check, both fail-closed

- **`--target-uuid` is missing from `TARGET_FLAGS`** (`src/writes.js`).
  `upsert block --target-uuid <uuid>` is a legitimate, fully bounded write that
  gets declined for "names no target". Add it.
- **PLAN.md Open Decision 1 gave advice that cannot be followed.** It said to
  create pages under a workspace node "via `--target-id`, which pages permit".
  Pages do not permit it. **Corrected 2026-09-06** — the entry now carries the
  correction and its verification, so the wrong flag cannot leak into an error
  message.

### Upstream errors are never masked

Worth asserting explicitly in PLAN.md, because it is currently only implicit:
reads bail on `res.code !== 0` before filtering (`src/main.js`), and writes are
declined before forwarding, so there is no path where this boundary swallows or
replaces a Logseq error. A declined write produces no upstream error because
upstream never ran.

---

## Ordering

1. Reference-admitted anchors. It is the model change; everything else is easier
   to reason about once the in-scope set is right.
2. Config home directory and profiles. Small once (1) lands, shares the closure
   code path.
3. Error vocabulary, including the free-standing page rule and the two
   fail-closed papercuts.

---

## Settled — do not re-litigate

- Journal content referring to an included node **is in scope by design.** It is
  Ethan's journal and he is the authority on how it is used. A node he wrote as
  a deliberate pointer to an included node is him saying it belongs with that
  node. Do not re-derive caution from first principles here.
- The user of this feature is not adversarial and may be trusted.
- The workspace belongs in the read set by function, so the agent can see what
  it has just written.
- Free-standing pages are declined. Nobody is proposing otherwise; the work is
  to decline them *by rule*, with an explanation.
- Rule (3) is one hop, not transitive. Revisitable later.
- No `bounds` subcommand. Self-explaining errors cover this, and a command only
  helps an agent that already knows to ask.

## Done out of band, 2026-09-06

Both were cheap, both are in `hooks/guard-logseq.js`, and both now have tests —
`test/guard.test.js`, which is the first coverage the hook has ever had.

- **The Electron API on 12315 is denied.** PLAN.md still puts that server out of
  scope, and that is unchanged: the door exists outside Claude Code and this
  does not close it. What it closes is the Claude-Code-shaped path to it, which
  is the same thing the other four patterns do. Anchored to a loopback host —
  `127.0.0.1`, `localhost`, `[::1]` — so prose naming the bare port does not
  match, since this package's own documentation discusses it.
- **The guard no longer false-positives on prose.** It matched its bypass
  patterns anywhere in a command string, so writing a document *about* the guard
  through a shell heredoc was denied. Heredoc bodies are now stripped before
  matching, because a body is data rather than a command.

  The exception is a heredoc fed to an interpreter — `bash <<'EOF'` executes its
  body — so those are kept and scanned. So is any shape the stripper does not
  model, such as two heredocs opened on one line: a missed strip is a false
  positive, an over-eager one is a hole, and only one of those is acceptable.

  The limit worth knowing: only heredocs are stripped. A bypass named inside an
  ordinary quoted string still matches. Extending this to quoted strings means
  parsing shell quoting, which is where it would stop being cheap.

---

## Still open

Nothing blocking. One item, deliberately deferred:

- **Transitivity of rule (3).** One hop is what ships. The journal is
  tree-shaped enough that pointing into an included branch from an excluded one
  is not a thing that happens much, so the extra hops would mostly add surface
  without adding reach. Worth revisiting once there is a week of living with
  rule (3) to reason from — the same way this document came out of a week of
  living with the first version.

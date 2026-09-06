# Handoff — second work session

Written 2026-09-06, after a week of living with the installed boundary. Read
[PLAN.md](PLAN.md) first; this document says what changes and why, and PLAN.md
is what gets amended once the work lands.

Nothing here is exploratory. Every decision below is settled with Ethan. The
open questions at the end are the only things still to ask about, and none of
them block starting.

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

Excluded: every node carrying an exclude tag, and its descendants. Subtracted
last — exclude wins.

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

### Change to existing behaviour, flagged

Applying the ancestor rule uniformly to *all* anchors means a tag-carrying node
nested inside a tree now pulls its ancestors into scope, which it does not
today. This follows from the provenance argument applied evenly, and one rule is
simpler than two. Confirm before shipping — it widens the current set rather
than only adding to it.

---

## Work item 1 — reference-admitted anchors

Touches `src/scope.js` and the cache signature.

- Add a flat `:block/refs` edge dump alongside the existing `:block/parent` one.
- Admit rule (3) in a single pass over tag-and-workspace anchors.
- Add ancestor closure. Ancestors do not expand.
- Subtract the exclude closure last, unchanged.
- Cache signature must cover the new shape so an upgrade invalidates.

Tests to pin: a ref-admitted node under an exclude tag stays excluded; a node
that refs a ref-admitted node is *not* admitted; an ancestor's other descendants
are not admitted.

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
- **PLAN.md Open Decision 1 gives advice that cannot be followed.** It says to
  create pages under a workspace node "via `--target-id`, which pages permit".
  Pages do not permit it. Fix the text before it becomes an error message.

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

## Still open

1. **The uniform ancestor rule** (above) widens the current set. Confirm.
2. **Refs to excluded nodes** — PLAN.md Open Decision 2, still genuinely open,
   and rule (3) makes it likelier to matter. An in-scope node whose content refs
   an *excluded node* renders that node's text inline. Page-title refs are fine
   by existing decision; content refs are the leak. As journal nodes enter
   scope, the population of in-scope nodes carrying arbitrary refs grows.
   Measure before deciding.
3. **The Electron API on 12315.** PLAN.md puts it out of scope and that still
   seems right. Noting only that `hooks/guard-logseq.js` already denies the
   db-worker base-URL environment variable, and denying `12315` is one more
   entry in the same array if it is ever wanted.
4. **The guard hook false-positives on prose.** Writing this document through a
   Bash heredoc was denied, because the hook matches its bypass patterns
   anywhere in a command string — including inside a file *about* the hook. It
   fails closed and is only an annoyance, but any session that edits these docs
   via shell will hit it. Narrowing the patterns, or exempting redirected
   writes, is a candidate for work item 3.

# Limiting Graph Access — options, grounded in what the CLI actually permits

Companion to `logseq-cli-data-shape.md`. Written 2026-08-30 against the
`[[Logseq-Interface]]` § *Features → Limiting Graph Access* writeup.

## The reframe

The previous attempt read *"without hampering their capacity for browsing and
searching"* as a hard boundary. Held that way, it forces a single requirement:
**preserve every command's full behaviour, and filter it.** That requirement is
unsatisfiable on this CLI, and the last effort died proving it.

Ethan has since clarified the line was an aspiration, not a constraint. That
frees the design, and the measurements below show the good answer was hiding
behind exactly that assumption.

## The finding the design falls out of

The four read commands do not fail the same way. They fail *complementarily*:

| | can inputs bound it? | can output be filtered? |
|---|---|---|
| `query` | **yes** — allow-set injects into `:where`; `pull` selectors honoured exactly | **no** — a projection like `[:find [?t ...]]` returns bare titles with no `db/id` to test |
| `show` / `search` / `list` | **no** — no scope argument exists; `show` re-pulls every ref at `[*]` by construction | **yes** — every entity in their output carries `db/id` |

Neither mechanism covers both halves. Either one applied alone is unsound or
crippling. **Applied to the half it fits, each is sound and cheap.**

That is the whole design. One gate was the mistake; two matched gates is the
minimal correct thing, not a compromise.

### Both halves verified

Allow-set injection into a query — the linchpin — works in two forms:

```
--query '[:find [?t ...] :in $ ?allow :where [?b :block/title ?t] [(contains? ?allow ?b)]]'
--inputs '[#{58429 58431 58432}]'
→ ["QueryLab Root","QueryLab Alpha","QueryLab Beta"]

--query '[:find [?t ...] :in $ [?allow ...] :where [?b :block/title ?t] [(= ?b ?allow)]]'
--inputs '[[58429 58431 58432]]'
→ same
```

Prefer the second for large sets: `[?allow ...]` seeds the join rather than
filtering after it.

Note this is **structural, not string splicing** — the thing Ethan ruled out.
A Datalog query is EDN: parse it, `conj` a clause onto the `:where` vector,
`conj` a binding onto `:in`, `conj` the set onto `--inputs`. Datalog-as-data is
precisely what makes the gate clean here.

## Computing the allow-set

Cheap enough to be uninteresting:

1. `[:find [?b ...] :in $ ?tag :where [?t :block/title ?tag] [?b :block/tags ?t]]` — roots, per tag.
2. `[:find ?c ?p :where [?c :block/parent ?p]]` — all 48,505 parent edges, one flat scan.
3. Transitive closure in JS.

Measured end to end: **1.87s of CLI fetch, <1ms of closure.** Cache it against
`[:find (max ?t) . :where [?b :block/updated-at ?t]]`, comparing for inequality
(CLAUDE.md fact 11). Do not use recursive Datalog rules for this (fact 10).

`:block/parent` closure subsumes page membership — descendants of page 42420 by
parent closure = 173, blocks with `:block/page 42420` = 173, exactly equal. One
closure covers both.

Visibility rule: **visible ⟺ (self or ancestor tagged `#creative`) ∧ ¬(self or
ancestor tagged `#private`).** Deny wins.

## Measured against the live graph — read this before building anything

| | |
|---|---|
| `#creative` roots | 42 |
| `#private` roots | 22 |
| allow-set after closure | **216** |
| deny-set after closure | 293 |
| visible (allow − deny) | **216** (currently disjoint) |
| total titled nodes | 50,392 |
| **share of graph visible** | **0.4 %** |

**The mechanism is not the bottleneck; the tagging posture is.** Of the 42
`#creative` nodes, one (`Logseq-Interface`, 173 descendants) supplies nearly the
whole allow-set. Most of the rest are bare `[[uuid]]` reference blocks in
journals — leaves, not hubs.

So the intended posture — *"project & technical hubs tagged once, all
descendants exposed"* — **is not yet in place.** Ship the gate today and Claude
sees 0.4% of the graph and is close to useless. That is a tagging session, not
an engineering problem, and it is the true first step. It is also good news:
the failure mode is "too closed", never "accidentally open".

## The options

### Option 1 — Two-gate shim *(recommended)*

A wrapper named `logseq`, ahead of the real CLI in PATH.

- **`query`** → structural EDN rewrite: append `[?allow ...]` to `:in`, the
  allow-set to `--inputs`, a membership clause per entity var bound in `:where`.
  Reject selectors containing reverse-refs (`:block/_page`, `:block/_parent`) —
  per fact 6 those walk outward past any scope, and rejecting is honest where
  filtering would be a lie.
- **`show` / `search` / `list`** → run unmodified with `-o json` forced, then
  drop non-member entities. **Redact rather than delete**: leave
  `{:db/id N :redacted true}` so structure survives and Claude can see that
  something exists, ask about it, and not silently misread the graph as smaller
  than it is.
- **everything else** — `--help`, `example`, `skill show`, `graph list`,
  `server list` — **passes through untouched.** This is what preserves the
  self-docs Ethan values, and it is most of the surface area.
- **writes** → resolve `--id`/`--uuid`/`--target-id`/`--target-page` to a
  `db/id`, require membership in the designated workspace subtree, using the
  same closure. Reuses everything already built.

*Why the shim and not a Claude Code hook:* a `PreToolUse` hook receives the
Bash **command string**, so gating there means parsing shell syntax — quoting,
pipes, env vars. That is the string splicing Ethan ruled out, and it is fragile.
A PATH shim receives `argv` already tokenised by the shell, and can filter
stdout, which a pre-execution hook cannot do at all. The precedent is already
there: `/c/Users/Ethan/bin/logseq` is *itself* a two-line shim (fact 12), so
this is the idiomatic layer here, not the hacky one Ethan feared.

*Cost:* one script. The allow-set logic is ~40 lines; the rest is argv routing.

### Option 2 — Query-only door

Expose one gated `query` and nothing else. Maximum soundness for minimum code —
no output filtering, no redaction rendering, no `show` tree reconstruction.
Genuinely austere: loses `show`'s ergonomics and the self-docs' worked examples.

Worth taking seriously as **the first commit of Option 1** rather than a rival:
it is Option 1 with the second gate not yet written, and it is shippable in an
afternoon.

### Option 3 — MCP surface

Replace the CLI with a small MCP server exposing three or four gated tools.
Cleanest conceptual boundary — the gate *is* the interface, nothing to bypass by
construction. But it discards the CLI's self-documentation, which the Guiding
Principles lean on hard ("defer to the on-demand self-documentation as much as
possible", "no duplication of documentation provided by Logseq").

Probably the right *destination* and the wrong *first step*.

## Will it survive Logseq updating?

Unevenly, and the two gates sit at opposite ends of the risk scale. Worth
knowing before committing, since the Guiding Principles note the CLI is
"evolving rapidly."

**The query gate is on bedrock.** It depends on: Datalog queries being EDN,
`:in` / `--inputs` positional binding, and `:block/parent` / `:block/tags`
existing. Those are the data model and the Datascript contract, not CLI surface
— they change only if Logseq re-architects the graph, in which case everything
in this repo is void anyway. It also **fails loudly**: if input arity or clause
shape breaks, the query errors (`Too few inputs passed`, exit 1). It cannot
silently start returning ungated data.

**The output gate is the brittle half**, because it depends on a *rendering* —
the human tree glyphs and table columns — which is presentation, exactly the
kind of thing a CLI changes without ceremony. Two mitigations, and they matter
more than the gate's cleverness:

1. **Fail closed** (above). Then a rendering change costs legibility, not
   secrecy.
2. **Pin a canary.** One fixture page with known ids; assert on startup that
   filtered output redacts what it should. It runs in well under a second and
   turns a silent format drift into a startup failure.

**What breaks noisily and is therefore fine:** new subcommands (unrecognised →
route to deny or pass-through-unfiltered by explicit policy, not by accident);
renamed flags (the shim's argv routing errors out); a changed error format
(errors carry no graph content, so pass stderr through untouched).

**The honest summary:** the query gate is close to permanent; the output gate
should be assumed to need occasional maintenance, and should be *built to fail
in the safe direction* so that maintenance is prompted by visible
over-redaction rather than discovered after a leak. That asymmetry is another
argument for Option 2 as the first commit — the durable half is also the half
that is faster to build.

## Honest limits

- **A shim is a guardrail, not a sandbox.** Calling the real binary by absolute
  path bypasses it entirely. Given the stated threat model — unintentional
  context poisoning, and an explicit "path of least resistance now, security
  later" — this is the correct trade, but it should be named, not glossed.
- **Three doors, not one** (fact 7). Gating the CLI leaves the db-worker HTTP
  server (per-session port) and the Electron API on `12315` wide open. Fine for
  a good-faith agent; not a security boundary.
- **`-o human` is *not* the cost it first appears — filter it in place.**
  Every human rendering puts an exact `db/id` at the start of the line: the
  prefix of each `show` tree line, the first column of the `list`/`search`
  table. So the shim does not need to force JSON and re-render at all. It reads
  the line's leading id, tests membership, and **rewrites the text after the
  tree glyph** to `[redacted]` — leaving the id, the indentation and the
  `├──`/`└──` glyphs untouched, so the tree stays structurally intact and
  Claude can still see the shape of what it may not read.

  This is line-oriented, needs no parser, and is the same few lines of code for
  both renderings. It also removes the tension with the 07/14 feedback
  ("default to human, not json"): the gate can keep human as the default rather
  than fighting it. Force JSON only for `query`, which is gated at input anyway.

  Demonstrated end to end with a ~10-line awk filter over real `show` output,
  allowing `173,182,58429,58431,58433`:

  ```
  173 > Library
  182   > Claude's Workspace
  58429 QueryLab Root
  58431 ├── QueryLab Alpha
  58433 │   ├── QueryLab Alpha Leaf 1
  58434 │   └── [redacted]
  58432 └── [redacted]
  58436     └── [redacted]
  ```

  Two rough edges found in the same test, both easy but worth naming so they
  aren't rediscovered: on the `list`/`search` **table** the redacted rows lose
  their column padding (pad the id to the header width), and the trailing
  `Count: N` still reports the *pre-filter* total, which would quietly mislead.
  Recompute it.

  **And one that is not cosmetic: the naive filter fails OPEN.** The first
  version passed any line it did not recognise straight through. Fed a line
  where the id was not the prefix, it emitted the content verbatim:

  ```
  $ printf 'QueryLab Secret Thing (id moved to end) 58432\n' | awk -f redact.awk
  QueryLab Secret Thing (id moved to end) 58432        # leaked
  ```

  That is exactly backwards for a gate, and it is the failure mode a Logseq
  rendering change would trigger. **Invert it: a line survives verbatim only if
  it carries an allowed leading id or matches a known structural pattern
  (header, `Count:`, blank); everything else is redacted.** Re-tested, the same
  input now yields `[redacted: unrecognised line]` while real output is
  unchanged. A rendering change then degrades to over-redaction — visibly
  annoying, never a leak.

- **The shim must read stderr, not just stdout.** Query-engine failures print
  bare `Failure(…)` on **stderr with no envelope, even under `-o json`**, so a
  wrapper that parses stdout as JSON sees empty output and no error. Branch on
  the **exit code** (`0` success, `1` for both error classes) and pass stderr
  through untouched — error text never contains graph content, so it needs no
  filtering, and swallowing it would blind Claude to its own mistakes.
- **Don't move the gate deeper.** `write-methods` is only the file-lock set and
  does not contain `apply-outliner-ops`, which is the CLI's actual write path;
  and `apply-outliner-ops` carries `:transact` and `:batch-import-edn` raw
  escape hatches (fact 14). Gating at the CLI's argv, where those ops are simply
  not reachable, avoids that whole surface.

## On the vocabulary

The model in *Ethan's Preferred Vocabulary* holds up against the census —
no refinement to suggest:

- **node = block & page & tag** — confirmed. One entity table; 50,392 titled
  nodes, no type attribute anywhere.
- **Role: page = block + name, may be free-standing** — exactly right, and the
  hedge is load-bearing: 1,888 pages have no parent, 79 do.
- **Role: tag = a node others depend on** — 30 nodes are pointed at by
  `:block/tags`. Role lives in that same attribute as ordinary tags, so "each is
  a node with special properties" is the literal data model, not an analogy.
- **hierarchy anchored by the child, parent singular** — `:block/parent` is
  cardinality-one on the child. The vocabulary matches the schema.

## Recommended next step

Not code. **Tag the hubs**, then re-run the measurement above. If the visible
share doesn't reach something like 10–20% of the graph, the gate isn't worth
building yet — and that number is one command away at any time.

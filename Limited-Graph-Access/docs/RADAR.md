# On the radar

Known rough edges and open questions, written down so the next session does not
have to rediscover them.

Ordered by what most constrains the next iteration, not by size. Sections 1–3
are **confirmed defects** found by a review pass on 2026-08-26, after the build
was called done; each one was reproduced by calling the function directly, and
each carries the probe that reproduces it. Sections 4–10 are the original list —
gaps and open questions, not bugs.

**Read §11 first.** It records that the graph has been reorganized since
everything else here was written, which expires every count and shape assumption
below it — including the ones §1–§3 cite.

The v0.1 claim needs qualifying because of §1: the proxy works, and reads are
redacted correctly *for the query shapes the tests exercise*. Three other query
shapes pass content through unfiltered. Fix §1 before tagging the graph — while
the graph is untagged the deny side is barely load-bearing and the holes are
mostly theoretical; the moment it is tagged they are not.

---

## 1. Redaction has three confirmed holes, all in `analyseFind`

`src/redact.js` decides which result columns to test for scope membership by
reading the `:find` clause of the request. The mechanism is right — a bare
integer is not self-describing, so the query has to disambiguate it. But the
analysis discards too much, and every error is in the leaking direction rather
than the over-redacting direction the module's own header claims.

All three share a root cause: **`analyseFind` reasons about the projected
column, when the thing that determines scope is the entity that was bound in
`:where`.** A row is safe only if every entity variable that contributed to it
resolves in scope. The current design cannot express that, because it throws
`?b` away the moment `?b` is not projected.

Reproduce all three (scope is `{1, 2}`, so node id 3 is withheld):

```bash
node -e "const transit=require('transit-js'), edn=require('./src/edn'), redact=require('./src/redact'), tv=require('./src/tv'); const scope=new Set([1,2]); const show=(l,q,r)=>{const o=redact.redactQueryResult(r,edn.read(q),scope); console.log(l,JSON.stringify(tv.plain(o.result)),JSON.stringify(o.stats));}; show('A','[:find ?title :where [?b :block/title ?title]]',transit.set([['Mental Health Diary'],['ok']])); show('B','[:find [?b ...] :where [?b :block/title ?t]]',transit.list([1,3,99])); show('C','[:find ?p :where [?b :block/parent ?p]]',transit.set([[3],[1]]));"
```

Observed output — all three keep everything and report nothing withheld:

```
A [["Mental Health Diary"],["ok"]] {"rows":0,"nodes":0}
B [1,3,99]                         {"rows":0,"nodes":0}
C [[3],[1]]                        {"rows":0,"nodes":0}
```

### 1a. Value columns are never scope-checked — `redact.js:151`

`keepRow` tests only columns that `analyseFind` marked as entity variables. A
query projecting an attribute *value* rather than the entity holding it is
checked against nothing: `?b` never appears in `:find`, so no column is tested,
and `?title` is a string so the `typeof row[i] === 'number'` fallback never
fires either.

This is the severe one, because it is the natural shape of a content search. The
[VIABILITY](VIABILITY.md) §1 example projects the node; project the title
instead —

```
[:find ?t :where [?b :block/title ?t] [(clojure.string/includes? ?t "diary")]]
```

— and an agent reads every matching title in the graph, including everything
under `denyNodes: [2238]`. The `PostToolUse` hook stays silent, because the
counters never moved.

### 1b. Non-tuple find specs bypass redaction entirely — `redact.js:149`

`keepRow` opens with `if (!Array.isArray(row)) return true;`. The collection
find spec (`[?b ...]`) and the scalar spec (`?b .`) return flat values rather
than tuples, so every element takes that early return. `redactValue` leaves bare
integers alone as well, so nothing downstream catches it.

Any agent query using the collection spec enumerates node ids across the whole
graph. Probe B above returns ids 3 and 99 against a scope set containing
neither.

### 1c. Ref-valued columns are not treated as entities — `redact.js:60`

`analyseFind` marks only `clause[0]` of a data pattern as an entity variable, so
a variable appearing solely in the *value* position of a reference attribute is
classified as a non-entity column.

`:block/parent`, `:block/page`, `:block/tags`, `:block/refs` and `:block/link`
all bind entity ids in value position. This is not a hypothetical query shape —
`src/scope.js:25` is exactly `[:find ?c ?p :where [?c :block/parent ?p]]`, which
is to say the scope computation itself is built on the form that leaks.

### What a fix looks like — and one approach to avoid

**1b is independent and small.** Datalog has four find-spec forms — relation
`[?a ?b]`, tuple `[[?a ?b]]`, collection `[?a ...]`, scalar `?a .` — all
documented, all recognisable from the `:find` clause. Normalise to a shape
`keepRow` understands before filtering. Unit-testable with no live graph.

**1a and 1c are not a patch to `analyseFind`. They are a design decision.**

The tempting fix is to track, per `:find` column, which entity variables fed it
through the `:where` graph, and drop the row when any contributor is out of
scope. Do not start there. It requires statically analysing a language we do not
control: `or-join` / `not-join` nesting, function clauses that bind fresh
variables from existing ones, `:in` inputs bound outside the query, and — the
one that sinks it — rule invocations like `(tags ?b [...])`, whose bodies live
in Logseq and whose bindings we would be guessing at. Every gap in that analysis
is a silent leak, which is exactly the failure mode being fixed. It is a static
analyser for someone else's language, and it fails open.

Two steps instead, in this order:

**Step 1 — fail closed.** This module's own header claims it "over-redacts
rather than leaking". Make that true: when the analysis cannot *prove* a column
is safe, drop the row. Small, sound by construction, fully testable. It will
over-redact on legitimate queries — but over-redaction is visible, it is
reported through the notice mechanism, and the resulting pain map shows exactly
which query shapes need step 2 rather than requiring anyone to predict them.
This is the change to make before the graph is tagged.

**Step 2 — clause injection**, listed in §9 as deferred. Deferring it as an
*optimization* was right; it is no longer only that. If the upstream `:where`
already excludes withheld entities, row analysis stops being load-bearing and
becomes a backstop for what `pull` drags outward — and that case is easy,
because `:db/id` inside a pull map is unambiguous and `redactValue` already
handles it correctly today. [ADR-0002](adr/0002-scoped-cli-wrapper.md) was right
that injection *alone* is insufficient, for that same `pull` reason. The pair is
what is sound; neither half is.

Step 2 wants a design pass of its own. Step 1 does not.

---

## 2. The write gate mis-reads two op shapes

`TARGETED_OPS` in `src/writes.js` maps each outliner op to the *single* argument
index holding its target. Two ops do not fit that shape, and they fail in
opposite directions.

Reproduce both:

```bash
node -e "const transit=require('transit-js'), writes=require('./src/writes'); const UU='0198c4a2-1111-4444-8888-aaaaaaaaaaaa'; const ctx={config:{workspaceRootTag:'CW'},workspace:{members:new Set([10])},resolve:async()=>10}; const op=(n,a)=>[transit.keyword(n),a]; (async()=>{ const blk=transit.map(); blk.set(transit.keyword('block/uuid'),UU); console.log('save-block  ->',JSON.stringify(await writes.checkOutlinerOps(['repo',[op('save-block',[blk,null])]],ctx))); console.log('move-blocks ->',JSON.stringify(await writes.checkOutlinerOps(['repo',[op('move-blocks',[[UU],UU,null])]],ctx))); })();"
```

### 2a. `move-blocks` checks the destination but not what is moved — `writes.js:25`

`'move-blocks': 1` points at the destination uuid. The blocks named at index 0 —
the ones actually being relocated — are never checked against the workspace
closure. The probe returns `{"allowed":true}` for a move whose *source* is
outside the workspace.

An agent can therefore lift any block in the graph, including under `denyNodes`,
out of Ethan's hierarchy and into Claude's Workspace. That mutates the graph
outside the workspace root, which is precisely what
[ADR-0003](adr/0003-writes-confined-to-a-workspace-root.md) exists to prevent —
*"every block on my graph, outside of Claude's workspace, has been manually
added by my keystrokes."* Removal violates that as much as addition does.

`delete-blocks` gets this right (index 0 is the uuid list). `move-blocks` needs
both index 0 and index 1 checked, so `TARGETED_OPS` values want to become lists
of indices rather than single ones.

### 2b. `save-block` is refused unconditionally — `writes.js:26`

`'save-block': 0` points at the block *map*, but `collectUuids` descends only
into JS arrays — it never inspects a transit map — so no uuid is ever found and
every `save-block` returns `allowed: false` with *"carried no target this gate
could identify"*.

`save-block` is how the CLI edits an existing block. So an agent can create a
block under Claude's Workspace and can never revise it. That contradicts the
stated posture that Claude has free rein inside its own workspace, and the
refusal message reads as a policy decision rather than the parsing gap it is.

Fix: teach `collectUuids` to read `:block/uuid` out of a transit map, or give
`save-block` its own extractor.

### Why the pattern matters more than either bug

Both are the same mistake — a one-index-per-op table applied to ops whose
argument shapes differ. `TARGETED_OPS` carries the caveat that it was assembled
by observing real CLI writes rather than from documentation, and should be
treated as incomplete by construction. That caveat turns out to cover *wrongly*
modelled ops, not just missing ones — and the two cases behave very differently:
an unknown op is refused loudly, a mis-modelled one is not. Worth an explicit
per-op argument-shape note in the table, and a test per entry.

**Prerequisite: capture real payloads first.** The patches here are a few lines
each, but the argument shapes above are inferred from an in-code comment that
was itself an observation — nobody has confirmed what the CLI actually sends for
`save-block` or `move-blocks`. Log raw `apply-outliner-ops` args at the proxy,
drive the CLI through each of the four ops against a scratch graph, and keep the
captures as fixtures. That is where the time goes, and it is the same fixture
work §10 asks for.

**One design question to settle before patching 2a.** Once both endpoints of a
move are checked, is inside→outside allowed? It places a node outside the
workspace, so by ADR-0003's reasoning it should not be — but that is a policy
call for Ethan, not an implementation detail.

---

## 3. Withheld counters are cumulative, so the notice is wrong after the first

`state.withheldSinceNotice` in `src/proxy.js:126` is incremented on every
withholding and **never zeroed** — not after `writeNotice()`, not when
`bin/report-withheld.js` consumes and unlinks the file. Each notice therefore
reports the running total for the proxy's lifetime, not the counts from the call
that just ran.

Three successive queries each withholding 5 rows produce notices reading 5, then
10, then 15. Over a 30-minute proxy lifetime the number drifts arbitrarily high.

This matters more than an off-by-N normally would: the notice is the *entire*
mechanism that makes filtering semi-transparent rather than silent
([ADR-0002](adr/0002-scoped-cli-wrapper.md)). A count that visibly does not
match what just happened trains the agent to disregard the line, which converts
semi-transparent filtering back into the silent kind.

`test/integration.test.js:142` asserts only `withheldRows > 0`, so the suite
stays green through all of it.

**Fix:** zero the counters inside `writeNotice()` after a successful write — the
file is the handoff point, so that is where "since notice" actually resets.
Interacts with §6: per-session notice files want per-session counters.

**Size:** small.

---

## 4. Policy is centralized but not configurable

`src/config.js` holds every tunable value in one place, which was the v0.1 goal.
It is still a *source file*: changing the policy means editing JavaScript, and
the proxy reads it once at startup, so a change needs the process killed.

Ethan has flagged wanting this configurable three times, in three different
contexts (allow tags, the workspace root, the graph name). Treat it as the
single most-requested change — it ranks below §1–§3 here only because those are
defects rather than gaps.

What it probably wants:

- A config **file** (EDN would match Logseq's own `cli.edn`; JSON is less
  pleasant to hand-edit but needs no reader).
- Reloaded when its mtime moves, on the same probe that already revalidates the
  scope set — the machinery for "cheap check, recompute on change" exists in
  `proxy.js:currentScope`, so this is mostly reuse.
- A way to see the *effective* policy — `/scope-health` reports a size, not
  which tags produced it. "Why is this node not visible?" is currently answered
  by reading code.

**Size:** small-to-medium. The reload path is the interesting part; the file
format is a coin flip.

---

## 5. Page vs. block is unmodelled

Ethan's framing: *"page = block, except when it doesn't"*. We never declared
whether `Claude's Workspace` is a parent page, a tag, or something that is both,
and the code quietly handles both by accident — `workspaceClosure` matches nodes
*titled* the root **and** nodes *tagged* with it, then closes over descendants.
That is why v0.1 works, and it is not a model.

Concrete places the gap shows:

- **`create-page` is refused unconditionally** (ADR-0003). Not because creating
  pages is dangerous, but because the op carries no parent, so there is nothing
  to check the write against. Everything an agent writes therefore lands as
  blocks under one node. Fine while the workspace is small; annoying later.
- `:block/page` vs `:block/parent` are different edges and only the second is in
  the closure. A node whose *page* is in scope but whose *parent* chain is not
  has never been reasoned about.
- Journals are pages too, and the deny policy leans on descendant closure.
- §1c is downstream of this: `:block/page` is one of the ref attributes whose
  value column escapes redaction, and nobody has decided what page-membership
  means for scope in the first place.

**This is the one that most wants a research pass before code.** Getting the
model right likely changes ADR-0003 and possibly ADR-0004.

---

## 6. Concurrent sessions share one notice file

The proxy is a singleton on a fixed port — deliberately, so sessions share the
computed scope set. But the withheld-count handoff is a single file at a fixed
path (`config.noticePath`), written by the proxy and consumed by whichever
`PostToolUse` hook reads it first.

Two Claude sessions querying at once will cross-talk: session A's withholding
can be reported into session B's transcript, or consumed by it and never shown
to A. Neither leaks content — the notice carries counts, never identities — so
this is a correctness-of-reporting bug, not an exposure one.

Fix is probably to key the notice by the session id the hook already receives on
stdin, and have the proxy accept it as a request header. Do it together with §3;
same code path, same handoff.

**Size:** small, once someone decides where the session id comes from.

---

## 7. The package is not installable

No README, no `bin` entry in `package.json`, `private: true`, absolute paths
hardcoded into the settings snippet in [INSTALL.md](INSTALL.md). Fine for one
machine; it is the reason wiring it up is a copy-paste-and-edit ritual rather
than a command.

If this ever wants to be handed to someone else, or to survive moving the repo:

- A `bin` entry so the hooks can be `logseq-scope-hook pre` rather than
  `node "E:/long/absolute/path.js"`.
- A `README.md` — right now the entry point is `CLAUDE.md`, which is written for
  agents, not people.
- Resolve paths relative to the repo rather than to the settings file.

**Size:** small, mechanical, worth doing right before any hand-off.

---

## 8. Observability is thin

`/scope-health` reports `scopeSize` and `baseUrl`. That is enough to answer "is
it up" and nothing else. Absent:

- Which policy produced this scope set.
- What was refused and why (a 403 tells the agent, but leaves no trace for
  Ethan).
- Timing. We know the scope computation is ~600ms from a one-off measurement,
  not from anything the running proxy reports.

Relevant because the failure mode we actually hit during the build — a redacted
read surfacing as `target-not-found` — was diagnosable only by reasoning about
the code. A "this call returned 0 rows, 3 withheld, policy X" trace would have
made it immediate. §1 strengthens the case: a per-call trace of *which columns
were treated as entity columns* would have exposed all three holes on the first
real query.

---

## 9. Deferred by design, listed so they are not rediscovered as bugs

- **Clause injection is not implemented.** Reads run unfiltered upstream and are
  redacted on the way back. It is an optimization
  ([ADR-0006](adr/0006-closure-computed-outside-datalog.md) territory), not a
  missing feature. *Superseded by §1:* this was previously described as
  "correct, and fast enough". The "fast enough" holds; the "correct" was resting
  on redaction being complete, which it is not. Injection is now step 2 of the
  §1 fix and belongs on the correctness path, not the performance one — it is
  the thing that makes row-column analysis a backstop instead of the mechanism
  everything rests on. This bullet is no longer a deferral.
- **One graph per proxy.** The db-worker binds to one graph; a call for another
  gets an explicit 403. Ethan has confirmed this is fine.
- **No adversarial hardening.** Guardrail, not sandbox — the standing posture.
  The proxy is trivially bypassed by unsetting one environment variable, and
  that is the intended design, not an oversight. This does *not* excuse §1:
  those holes are reachable by ordinary, well-intentioned queries, not by an
  agent trying to get around anything.
- **`refusedMethods` was assembled by observation**, not from a spec. A Logseq
  update could add a bulk method that is not on the list. There is no mechanism
  that would notice. Same failure family as §2 — a table built by watching what
  the CLI does, with no signal when it is wrong rather than merely incomplete.
- **Windows-shaped discovery.** `upstream.js` reads `~/logseq/server-list`
  directly rather than shelling out to the CLI, because Node cannot spawn the
  bash-script shim on Windows (CLAUDE.md fact 12). Portable in principle,
  untested elsewhere.

---

## 10. Test coverage gaps

49 tests pass — and passed while every defect in §1–§3 was live. That is the
most useful thing this section can say about itself.

- **Nothing tests a query shape the tests did not author.** The redaction suite
  covers the relation find spec with the entity projected, which is the one
  shape that works. Table-drive it over: value-only projections, collection and
  scalar find specs, ref attributes in value position, aggregates, and `pull`
  inside `:find`. A generated matrix would have caught 1a–1c in one run.
- **The write gate has no per-op test.** `TARGETED_OPS` has four entries; the
  suite exercises the shape of one. One test per entry, asserting both the
  allowed and the refused direction, catches §2 and any future entry added the
  same way.
- The parity and integration suites **skip themselves** if the graph is
  unreachable, printing to stderr. A green run that tested nothing looks almost
  identical to a green run that tested everything. (This was a real bug once
  already — see the comment in `test/parity.test.js`.)
- Assertions are too weak in places to be load-bearing:
  `test/integration.test.js:142` checks `withheldRows > 0` where it means "the
  count from this call", which is why §3 survived.
- No CI, so nobody is running these except by hand.
- The write gate's end-to-end verification used a scratch graph that has since
  been deleted. Re-running it means re-creating the fixture by hand. Worth a
  script if writes get touched again.

---

## 11. The allow-tag list is scaffolding, and the graph underneath it has moved

Two related things, both from Ethan on 2026-08-26, after the build session.

### 11a. `Projects` and `Blog-Content` were test scaffolding — remove them

`config.js:allowTags` reads `['creative', 'Projects', 'Blog-Content']`. Only the
first is policy. The other two were added during the build because `#creative`
was almost unpopulated at the time, and a scope set of nearly nothing exercises
none of the mechanism — an allow closure with no members makes every read look
correctly redacted whether or not redaction works. They are test fixtures that
were left in the policy file.

Ethan has since populated the graph, so they can come out. Doing so shrinks the
scope set, which means:

- Any figure in these docs derived from the three-tag allow set is now wrong in
  the *narrowing* direction. Re-measure, do not adjust.
- It interacts with §1 step 1 (fail closed): a smaller allow set makes
  over-redaction more visible, sooner. That is the intended direction, but the
  two changes landing together will make it hard to attribute any given empty
  result to one or the other. Change one, measure, then the other.
- The parity and integration suites assert against whatever `config.allowTags`
  says at the time; check whether any test hardcodes the three-tag list rather
  than reading it from config.

Related: §4 wants this configurable rather than edited in a source file. The
removal is a one-line edit either way — do not wait for §4.

### 11b. Every graph-shaped assumption in this repo predates a reorganization

Since the build session Ethan has done a substantial reorganization of the
graph. Anything in these docs, the ADRs, or CLAUDE.md that describes the graph's
*contents* or *shape* — counts, ratios, which tags exist and how populated they
are, where the diary nodes live, what the workspace root looks like, which nodes
have which parents — was measured before that and should be treated as expired,
not as a baseline to diff against.

This is the same failure mode CLAUDE.md fact 9 already warns about (counts drift
fast enough to break exact regression checks), except the drift here is
structural rather than incremental: a reorganization moves parent edges, and the
whole scope model is a closure over parent edges.

Concretely stale until re-measured:

- The deny-set figures — "397 of the 491 diary nodes" in `scope.js`, the 523 →
  565 drift in CLAUDE.md fact 9, the allow 142 / deny 565 pair in fact 10.
- `denyNodes: [2238]`. Entity ids survive a reorganization, but confirm 2238 is
  still the Mental Health Diary node before trusting it, and confirm nothing new
  needs adding to the list.
- Whether `Claude's Workspace` is still matched the way `workspaceClosure`
  assumes — §5's page-vs-block gap means it matches by title *or* tag, and a
  reorganization is exactly the kind of event that changes which one is true.
- The §1 repro scripts are unaffected: they pass a synthetic scope of `{1, 2}`
  and never touch the graph. They stay valid.

**Do this before the §1 fix, not after.** Re-run the scope computation, record
the new numbers with their date, and treat that as the baseline the fix is
measured against.

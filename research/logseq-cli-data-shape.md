# Logseq CLI: the shape of returned data, and how to constrain it

Measured 2026-08-30 against `Logseq-DB-Aurelius` (CLI build `b09316a`, 2026-07-13).
Every claim below carries a *Verify* line. Counts drift; ratios and shapes don't.

Scratch fixture used throughout: a subtree under `[[Claude's Workspace]]` —
`QueryLab Root` → `QueryLab Alpha` → two leaves (one with a grandchild) — plus
`QueryLab Beta` → one leaf, and a deliberate `QueryLab Decoy` sibling *outside*
Root but *on the same page*. The decoy is the whole point: it is what proves a
scope actually excludes rather than merely appearing to.

Remove it with `logseq remove block --graph Logseq-DB-Aurelius --id '[<root-id>,<decoy-id>]'`
(resolve ids by title first, see §7).

---

## 0. Start here — is what came back id-shaped?

If you intend to manipulate CLI output, one question predicts almost everything:
**does the returned data carry entity identity, or is it just values?**

The graph is one flat table of ~50k **nodes** (block & page & tag — see §1).
A CLI result is therefore one of two things:

- **A bundle of nodes.** Every item carries a `db/id`. You can include, exclude,
  join, re-fetch, diff — identity travels with the data. `show`, `list` and
  `search` return *only* this shape, always.
- **A bundle of values.** `[:find [?t ...]]` returns bare titles. `(count ?e)`
  returns a number. Identity was projected away and **cannot be recovered from
  the result**. Only `query` can produce this shape — and it does so whenever
  you don't ask for ids.

That is the whole of it. Three of the four read commands are id-shaped by
construction; `query` is id-shaped only if you write it that way
(`(pull ?b [:db/id …])` or `:find ?b`).

**Practical consequence:** anything you want to do *to* a result set — filter it,
gate it, cache it, diff it across runs — should be expressed over ids, and you
should make your queries id-shaped so that it can be. A query that projects
titles has thrown away the handle before you got it back.

**Ids are not a JSON thing.** They are equally exact in human output — the line
prefix in `show`'s tree, the first column of the `list`/`search` table — and
cheaper to get there (§2). Choosing `human` vs `json` is choosing *how many
fields ride along with the id*, not whether identity is present.

---

## 1. There is no node/block distinction in the returned data

The graph is one flat entity table. "Page", "tag", "task", "block" are not
different record types — they are ordinary entities that happen to carry an
extra attribute or tag.

Attribute census on the live graph:

| attribute | entities |
|---|---|
| `:block/uuid` | 50,566 |
| `:block/title` | 50,392 |
| `:block/created-at` / `:block/updated-at` | 50,544 |
| `:block/order` | 48,617 |
| `:block/parent` | 48,505 |
| `:block/page` | 48,427 |
| `:block/tags` | 2,987 |
| `:block/name` | 1,967 |
| `:db/ident` | 226 |

Read that as: ~50.5k entities exist; ~48.5k of them sit inside a page
(`:block/page`) and under a parent (`:block/parent`); the ~1,967 that carry
`:block/name` (a lowercased title, the uniqueness key) *are* the pages. A page
is a block with a name. Role — Page / Tag / Task — lives in `:block/tags`,
the same attribute as ordinary user tags; there is no type field.

Consequence for manipulation: **results are not pre-separated into nodes and
blocks, and nothing will separate them for you.** You choose the grouping by
what you ask for. To split, test for the discriminating attribute yourself:
`[?e :block/name _]` is a page, `(not [?e :block/name _])` with `[?e :block/page _]`
is a block inside one.

*Verify:* `logseq query -g <g> -o json --timeout-ms 180000 --query '[:find ?a (count ?e) :where [?e ?a]]'`
— reproduces the census. Counts will have moved; the ordering of magnitudes should not.

---

## 2. Three different envelopes, depending on the command

This bites anyone writing a generic post-processor.

| command | JSON shape |
|---|---|
| `query` | `{"status":"ok","data":{"result": …}}` |
| `list *`, `search *` | `{"status":"ok","data":{"items":[ … ]}}` |
| `show` | `{"status":"ok","data":{"root":{…},"linked-references":{…}}}` |

`--output` has three modes and they are not cosmetic:

- `json` — the envelope above. **Lossy in one specific way: keywords lose their
  leading colon.** `:logseq.property/status.done` comes back as the string
  `"logseq.property/status.done"`, indistinguishable from a plain string. To
  feed a value back into a query you must re-add the `:`.
- `edn` — same envelope as EDN, keywords intact (`:status :ok`). **Lossless.**
  Use this whenever a value will round-trip back into another query.
- `human` — **a different rendering per command, not a uniform "unwrapped EDN".**
  This is easy to get wrong. Only `query` prints EDN:

| command | `-o human` output |
|---|---|
| `query` | the result as EDN, unwrapped — `[182 "Claude's Workspace"]` |
| `list *`, `search *` | a **column table** with a `Count: N` footer |
| `show` | a rendered **tree** with ancestor breadcrumbs and `├──` glyphs |

### Human mode is the right default, and its ids are exact

**`db/id` is first-class in every human rendering, and is not lossy.** It is the
line prefix in `show`'s tree, the first column of the `list`/`search` table, and
present in `query`'s EDN. `grep -oE '^[0-9]+'` over a human `show` is a complete,
correct id extraction. **Do not reach for `-o json` merely to obtain ids** — that
is the single most common reason to over-use JSON, and it is unnecessary.

What *is* lossy in the human table is narrow and specific: timestamps render as
relative strings (`1 hour ago`), not epoch ms, and long titles are elided with
`…`. Parse the id column freely; do not parse those two fields.

**JSON's bulk is concentrated in `show`, and it is the ref expansion (§4) doing
it.** For `[[Logseq-Interface]]` at `--level 10 --linked-references false`:

| | human | json |
|---|---|---|
| bytes | 26,746 | 75,965 (**2.8×**) |
| `db/id` occurrences | 175 | **682** |

Both renderings describe the same 175 nodes. JSON's extra 507 ids are ref
targets re-pulled at `[*]` — so for the id-extraction task JSON is not merely
bigger, it is *ambiguous*, mixing tree nodes with expanded ref stubs that a
naive scan cannot tell apart. Human's 175 are exactly the tree.

The size claim does **not** generalise to `list`, though: `list page` is 259,266
bytes human against 214,942 json, because the table pads every column to a fixed
width. `list`/`search` JSON carries no ref expansion and is lean. So: prefer
human by default and for ids everywhere; reach for JSON when you need exact
timestamps, untruncated titles, ref structure, or a machine-readable envelope.

### But human *is* a compromise — on fields, not on ids

Do not over-read the above. Human output is a strict and fairly aggressive
**subset**. For one block, human gives id, title, and ancestor breadcrumbs
(plus `#Tags` where present) — three fields. The same block in JSON carries
eleven:

`db/id`, `block/title`, `block/uuid`, `block/parent`, `block/page`,
`block/order`, `block/refs`, `block/created-at`, `block/updated-at`,
`block/tx-id`, `logseq.property/created-by-ref`

So: **identity is lossless in human; everything else is heavily reduced.** If
you need refs, ordering, properties, timestamps or uuids, JSON is not optional.
The correct summary is "human is the right default and the right way to get
ids", *not* "human and JSON carry the same information."

*Verify:* the two `wc -c` runs above, and
`show --page <p> -o human | grep -cE '^[0-9]+'` against
`show --page <p> -o json | grep -o 'db/id' | wc -l`.

### Errors: two classes, and only one of them uses the envelope

- **CLI validation errors** — bad options, malformed query, unknown command.
  These honour `--output`: an envelope on **stdout** in `json`/`edn`, and
  `Error (invalid-query): <message>` in `human`.
- **Query-engine failures** — anything Datascript itself rejects at run time
  (missing rules var, wrong input arity, a bad regex literal). These print bare
  `Failure(<message>)` on **stderr**, with **no envelope, in every output mode
  including json**. A parser that only reads stdout as JSON sees empty output
  and no error.

**Exit codes are reliable and are the thing to branch on:** `0` on success, `1`
on both error classes (a missing page included). Beware measuring this through
a pipe — `cmd | head` reports `head`'s status, not the CLI's.

Note there is no `jq` on this machine. For JSON post-processing use
`node -e` (Node ships with the CLI) or Python; for EDN, prefer parsing in
Clojure/babashka rather than regexing it.

*Verify:* `logseq list page -g <g> -o human | head -3` — a table with relative
timestamps, not EDN. Then
`logseq query -g <g> -o json --query '[:find ?b :where (parent ?b 1)]' 2>/dev/null`
— stdout is empty, the `Failure(…)` went to stderr despite `-o json`. Re-run
without the pipe and check `$?` is 1.

---

## 3. Every Datascript `:find` form works, and the form dictates the shape

The CLI passes `--query` through to Datascript essentially untouched. All four
find-spec shapes behave exactly as upstream:

| `:find` spec | returns | example result |
|---|---|---|
| `?e ?t` (relation) | list of tuples | `[[182,"Claude's Workspace"]]` |
| `[?e ?t]` (tuple) | one flat tuple | `[182,"Claude's Workspace"]` |
| `[?e ...]` (collection) | flat list | `[182]` |
| `?t .` (scalar) | bare value | `"Claude's Workspace"` |
| `(count ?e) .` | bare number | `1967` |

This is the cheapest shape control available and it is under-used. A relation
find wraps every row in a list even when the row has one element — `[[{...}],[{...}]]` —
which is pure noise if you only ever wanted a sequence of maps. `[(pull ?b […]) ...]`
gives you `[{...},{...}]` directly. Prefer it.

Aggregates (`count`, `count-distinct`, `max`, `min`, `sum`) all work.

*Verify:* run each row's find-spec against `[?e :block/name "claude's workspace"]`
and compare the JSON. If a relation find stops wrapping rows, Datascript changed.

---

## 4. `pull` inside `query` is honored exactly — unlike the pull API

This is the single most important fact for controlling returned data, and it
**refines a known caveat in the workspace CLAUDE.md** (fact 13), which is true
of the *pull path* but not of the *query path*.

Ask for one attribute and you get one attribute:

```
[:find (pull ?e [:block/title]) . :where [?e :block/name "claude's workspace"]]
→ {"block/title":"Claude's Workspace"}
```

Reference-valued attributes come back as bare `{"db/id": N}` stubs, **not**
expanded — `[*]` on the same page returns `"block/refs":[{"db/id":24},{"db/id":156}]`.
You opt into expansion explicitly with a nested selector
(`{:block/refs [:block/title]}`), and only to the depth you name.

Contrast `logseq show --page "Claude's Workspace" -o json`, which has no
selector at all and re-pulls every `:block/refs` target as a full map — with
`--level 1` still set. `show`'s shape is fixed and unbounded; you cannot narrow it.

**Rule of thumb: if you care about the shape of what comes back, use `query` with
an explicit `pull` selector. Use `show` only for human reading.**

*Verify:* pull with `[:block/title]` and confirm exactly one key comes back.
Then `logseq show --page <p> --level 1 -o json` and confirm nested full maps
appear under `linked-references[].block/refs`.

---

## 5. Filtering: predicates work, and they are the good path

Datalog predicate and function clauses run fine. Confirmed working:

- string: `[(clojure.string/includes? ?t ?needle)]`, `clojure.string/lower-case`, `str`
- comparison / arithmetic: `[(>= ?a ?b)]`, `[(* ?a 86400000) ?ms]`, `[(- ?a ?b) ?c]`
- existence: `[(missing? $ ?e :logseq.property/built-in?)]`, `[(get-else $ ?e :block/updated-at 0) ?v]`
- logic: `(not …)`, `(not-join […] …)`, `(or-join […] …)`, `(and …)`
- arbitrary fns bind normally: `[:find ?x . :in $ :where [(+ 1 2) ?x]]` → `3`

The four built-in saved queries (`logseq query list`) are the best available
documentation for this — `task-search` alone demonstrates `lower-case`,
`includes?`, `get-else` and `or-join` in one query. Read them before writing your own.

### Regex: pass the pattern as an input, never as a literal

`#"Leaf \d"` inside `--query` fails with `Failure(n.exec is not a function)` —
the reader literal does not survive EDN transport. Escaping it
(`re-pattern "Leaf \\d"`) fails differently, at shell/EDN parse: `invalid query edn`.

The reliable form is to pass the pattern string through `:in` and build it inside:

```
--query '[:find [?t ...] :in $ % ?root ?rx :where (desc ?b ?root) [?b :block/title ?t]
          [(re-pattern ?rx) ?re] [(re-find ?re ?t)]]'
--inputs '[<rules> 58429 "Alpha.*Leaf"]'
```

→ `["QueryLab Alpha Leaf 1","QueryLab Alpha Leaf 2"]`

*Verify:* run the literal-regex version and confirm `n.exec is not a function`
still appears. If it succeeds, the transport was fixed and this section is stale.

---

## 6. Scoping to part of the graph — the answer is yes, four ways

Ranked from cheapest to most general.

**(a) By page.** One join.
```
[:find (pull ?b [:db/id :block/title]) :where [?b :block/page ?p] [?p :block/name "claude's workspace"]]
```
Returns all 8 fixture blocks. Note `:block/page` is the *containing page*, flat —
it does not care about nesting depth.

**(b) By direct parent.** A literal entity id is legal in **value** position:
```
[:find (pull ?b [:db/id :block/title]) :where [?b :block/parent 58429]]
```
→ only `QueryLab Alpha` and `QueryLab Beta`. This is worth stating plainly because
CLAUDE.md fact 5 notes that `:db/id` cannot appear as an *attribute*
(`[?p :db/id 2238]` is rejected) — that restriction does not extend to entity ids
as values. Still prefer binding through `:in` for anything reusable.

**(c) By subtree (transitive) — supply your own rules via `%`.**
This is the real answer to "scope a search to some specified part of the graph."

```
--query '[:find [?t ...] :in $ % ?root :where (desc ?b ?root) [?b :block/title ?t]]'
--inputs '[[[(desc ?b ?r) [?b :block/parent ?r]]
            [(desc ?b ?r) [?b :block/parent ?m] (desc ?m ?r)]]
           58429]'
```
→ exactly the 6 descendants. **The decoy is excluded**, despite living on the same
page and matching on title. That is the proof the scope is real.

> **Built-in rules are available — put `%` LAST in `:in`.** The CLI injects
> `db-query-dsl-rules` on exactly that condition
> (`query.cljs:333-334`, `(= '% (last (:in query-map)))`). So
> `:in $ ?root %` with `--inputs '[58429]'` lets you write `(parent ?root ?b)`
> with no rules of your own; `:in $ % ?root` fails with a misleading
> `Too few inputs passed`, which is a *placement* error, not a missing feature.
> Vocabulary: `parent`, `tags`, `page`, `page-ref`, `has-ref`, `self-ref`,
> `alias`, `block-content`, `property` (+ ref/scalar variants), `task`,
> `priority`, `between`, `class-extends`. Passing your own rules positionally
> still works and is what the example above does.

**(d) By tag / class.** Scope to everything on pages carrying a tag:
```
[:find (count ?b) . :in $ ?tag :where [?c :block/title ?tag] [?p :block/tags ?c] [?b :block/page ?p]]
```

### The one caveat that matters

Scoping the `:where` clause bounds *which entities match*. It does **not** bound
what a `pull` reaches — a reverse-pull (`:block/_page`, `:block/_parent`) walks
outward from a scoped node into everything around it. Combine a tight `:where`
with a tight, forward-only `pull` selector. If your selector contains a
reverse-ref, your scope is decorative.

*Verify:* `[:find (pull ?p [:db/id {:block/_page [:db/id :block/title]}]) :where (…scoped…)]`
returns siblings that failed the scope predicate.

### What cannot be scoped

`logseq search block --content "QueryLab"` returns **all 8** fixture blocks,
decoy included. `search` and `list` take no scope argument — `list node` accepts
only `--tags` and `--properties` (and requires at least one of them), plus
`--fields`, `--limit`, `--offset`, `--sort`, `--order`. They are convenience
wrappers, not a filtering surface. **Anything genuinely scoped must go through
`query`.**

---

## 7. `--inputs` semantics

Positional, one-to-one with `:in` after the implicit `$`. Mismatches fail loudly
(`Too few inputs passed, expected: [$ ?a ?b], got: 2`), which is a mercy.

Two asymmetries worth knowing:

- **Ad-hoc `--query` gets nothing injected.** `:in $ ?a` with no `--inputs` fails.
- **Saved `--name` queries get `?now-ms` appended automatically.** `recent-updated`
  declares one input (`recent-days`) but its `:in` is `$ ?recent-days ?now-ms`;
  `--inputs '[1]'` works. Don't pass the clock yourself.

The rules vector `%` is passed as an ordinary positional input (see §6c).

### Resolving user-property idents

User properties are **slug-suffixed with a random token** — `related` is stored as
`:user.property/related-NvOkBq_v`, `Published` as `:user.property/Published-oFAMb9zx`.
You cannot guess these, and they differ per graph. Look them up by title:

```
[:find ?title ?ident :where [?p :db/ident ?ident] [?p :block/title ?title] [?p :logseq.property/type _]]
```

This also gives you every built-in property ident. Build the map once per session
and cache it; do not hardcode a slug into anything durable.

*Verify:* the query above should list both `logseq.property/*` and
`user.property/*-<token>` entries. If a slug you hardcoded is absent, the property
was recreated and got a new token.

---

## 8. Value encodings you will have to handle

- **Timestamps** (`:block/created-at`, `:block/updated-at`) are epoch **milliseconds**, integers.
- **`:block/order`** is a fractional-index *string* (`"cHw1V"`, `"a2"`), not a number.
  Sort lexicographically; never parse it as numeric.
- **`:block/name`** is the lowercased `:block/title`. Match on `:block/name` for
  page lookup — `[?e :block/name "claude's workspace"]` — and it is case-sensitive
  against the lowercased form.
- **`:db/ident`** is a keyword; see the JSON colon-loss caveat in §2.
- **Reference values** are `{"db/id": N}` maps unless you nested a selector.
- **`node/type`** (e.g. `"page"`) appears in `list node` output but is **synthesized
  by the CLI** — it is not an attribute in the database. Do not query for it.

---

## 9. Volume and cost

- **No result cap.** `[:find [?t ...] :where [?b :block/title ?t]]` returned
  ~4.0 MB / 40,310 distinct titles in one response, untruncated. Pagination is
  your problem, and `list` is the only command offering `--limit`/`--offset`.
- **Raise `--timeout-ms`.** The 10 s default is not enough for anything recursive
  or graph-wide. 60,000–180,000 is routine. A bare `Failure(request timeout)`
  reads like a broken query but usually is not — re-run long before debugging logic.
- **Do the closure yourself when it's hot.** Per CLAUDE.md fact 10, pulling all
  `:block/parent` edges flat (~0.26 s) and computing the transitive closure in JS
  (~64 ms) beats recursive rules (~2.6 s) by about 10×. Use rules for clarity and
  one-offs; use the flat edge dump inside a loop.

---

## 10. Practical recipe

For anything where you intend to manipulate the result:

1. `-o edn` if values round-trip into another query; `-o json` if they land in
   JS/Python and you need fields beyond the id. For ids alone — including in a
   script — human is correct, smaller, and unambiguous; see §2.
2. `:find [(pull ?b [ …explicit forward attrs… ]) ...]` — collection spec, explicit
   selector, no `[*]`, no reverse-refs.
3. Bind every parameter through `:in` / `--inputs`, including regex strings and
   the rules vector. Nothing interpolated into the query text.
4. Scope in `:where`, and remember the selector must be tight too.
5. `--timeout-ms 60000` as a floor.

```
logseq query -g Logseq-DB-Aurelius -o edn --timeout-ms 60000 \
  --query '[:find [(pull ?b [:db/id :block/title :block/order]) ...]
            :in $ % ?root ?needle
            :where (desc ?b ?root) [?b :block/title ?t]
                   [(clojure.string/includes? ?t ?needle)]]' \
  --inputs '[[[(desc ?b ?r) [?b :block/parent ?r]]
              [(desc ?b ?r) [?b :block/parent ?m] (desc ?m ?r)]]
             58429 "Leaf"]'
```

---

## 11. Non-CLI doors (not measured here)

Per CLAUDE.md fact 7 there are three independent agent-facing surfaces, not one:
the CLI, the db-worker-node HTTP server the CLI talks to (`LOGSEQ_CLI_BASE_URL`,
per-session port — `logseq server list`), and the Electron API server on
`127.0.0.1:12315` with `/api` and `/mcp` routes and bearer auth. The Electron
`/api` datascript endpoint reportedly *does* inject Logseq's built-in rule set,
which would explain the `(parent …)` discrepancy in §6c — untested here, and the
obvious next experiment if built-in rules are wanted.

---

## Open questions

- Does the Electron `/api` datascript route inject built-in rules (`parent`,
  `tags`, `property`)? If so it is the better door for rule-heavy scoping.
- Is there a documented list of Logseq's built-in rule names anywhere, or must
  they be read out of the source?
- Can `--inputs` carry a second database (`$db2`) for cross-graph joins?

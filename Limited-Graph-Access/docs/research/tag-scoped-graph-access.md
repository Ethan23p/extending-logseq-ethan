# Tag-scoped graph access for AI agents (Logseq DB)

Investigated 2026-08-23 against primary sources only: the Logseq source tree at
`E:\Hume General\Repos\logseq-source` and the installed `logseq` CLI's own
`--help` / `skill show` output. No web sources. No graph was mutated; every CLI
call below is a read (`query`, `list`, `search`, `server list`, `--help`).

Legend: **[V]** = verified by running a command or reading the code cited.
**[I]** = inferred from code I read but did not execute.

This is a **record of evidence**, kept as written rather than revised as the
design moved. For where the design currently stands, read
[../VIABILITY.md](../VIABILITY.md). One note for a returning reader: §5 ranks a
`LOGSEQ_CLI_BASE_URL` proxy first and downgrades it over a bypass an agent could
perform deliberately. That objection carries no weight under the current
guardrail-not-sandbox posture, so §5's ranking stands on its own terms again.

---

## TL;DR

- **CORRECTION 2026-08-23 — see §7.** The claim below understated the picture: it
  is true of the *CLI* path only. The Electron app ships a documented HTTP API
  server with an MCP endpoint and bearer-token auth. Read §7 first.
- Logseq DB has **no access-control layer of any kind** *along the CLI path*. Not in `cli.edn`, not in
  the CLI, not in the db-worker-node server, not in the DB schema. `thread-api/q`
  is a bare `d/q` over the whole connection. **[V]**
- Every agent-facing read funnels through **one** chokepoint:
  `POST {base_url}/v1/invoke` on the db-worker-node HTTP server. **[V]**
- That chokepoint is interceptable today, without patching Logseq, because the
  CLI takes its base URL from the env var **`LOGSEQ_CLI_BASE_URL`** and, when set,
  skips server discovery entirely. Point it at a filtering reverse proxy. **[V —
  built one and ran a query through it.]**
- Tag membership is **not** inherited — not by child blocks, not by blocks on a
  tagged page. But Datascript rules ship with a recursive `parent` rule, so
  "this block or any ancestor is tagged `#creative`" is one `or-join` away. **[V]**

---

## 1. The agent-facing surface

### 1.1 `logseq agent bridge` is not a read API

`agent bridge` is an **outbound task dispatcher**, not an inbound read surface.
It polls the graph for blocks tagged `:logseq.class/Task` whose
`:logseq.property/assignee` matches the agent name
(`cli/lib/agent.ml:199-222`, `cli/lib/agent.ml:989-1060`), then spawns:

```
codex --sandbox danger-full-access exec <prompt>
```

— `cli/lib/agent.ml:304-306` (`codex_command_prefix`), invoked from
`cli/lib/agent.ml:2251+` (`execute_bridge_forever`). `codex-bin` is overridable
from `cli.edn` (`cli/lib/agent.ml:296-297`). **[V — read the source; did not run
the bridge.]**

Its master prompt hard-codes graph-scoping *as text*, not as enforcement:

> `"Do not operate outside the target graph."` — `cli/lib/agent.ml:52`
> `"Subagents may read graph context but must not write graph content."` — `cli/lib/agent.ml:54`

These are prompt strings. Nothing enforces them. The spawned Codex process runs
with `--sandbox danger-full-access` and reads the graph through the same CLI as
anyone else. **[V]**

`logseq agent bridge --help` lists **zero** command options — no scope, no tag,
no filter. **[V]**

### 1.2 The built-in skill tells agents to use the CLI

`logseq skill show` emits a `logseq-cli` SKILL.md whose entire content is
"run `logseq <command>`, check `--help` first, use `logseq example`". **[V]**
Relevant excerpts:

- "`query list` returns both built-ins and `custom-queries` from `cli.edn`."
- "`agent bridge` starts/reuses db-worker-node, listens to db-worker-node events,
  scans routable tasks on startup and each event, starts one in-process master
  Codex session..."
- "Tags must already exist and be public. If needed, create the tag first with
  `upsert tag --name "<TagName>"`."

There is **no mention of scoping, filtering, privacy, or restricted access**
anywhere in the skill. The skill is a usage guide, not a policy surface. **[V]**

### 1.3 Is there an MCP server / HTTP API?

- **MCP: no.** Grepping `cli/` and `src/main/` for `mcp` (case-insensitive)
  returns only `src/main/frontend/components/server.cljs` and
  `settings.cljs` — UI components, not a Model Context Protocol server. **[V]**
- **HTTP API: yes** — the db-worker-node server. Routes are defined in
  `src/main/frontend/worker/db_worker_node.cljs:333-420` (`make-server`):
  - `GET /healthz`
  - `GET /v1/events` (SSE)
  - `POST /v1/import-db-binary`
  - `POST /v1/invoke`  ← everything else
  - `POST /v1/shutdown`
  **[V]**
- `logseq server list` on this machine: **[V]**
  ```
  repo                          graph               pid    host       port   base-url                status  owner-source  owned
  logseq_db_Logseq-DB-Aurelius  Logseq-DB-Aurelius  21572  127.0.0.1  58944  http://127.0.0.1:58944  ready   electron      false
  ```
  Note `owner-source electron` — the desktop app owns this server and the CLI
  attaches to it. Same process serves the UI and the CLI.

### 1.4 The chokepoint

**`POST {base_url}/v1/invoke` with `{"method": "thread-api/…", "argsTransit": …}`.**

CLI side: `cli/lib/transport.ml:98-118` (`invoke`) builds that body
(`invoke_body`, `cli/lib/transport.ml:92-96`) and POSTs to `base_url ^ "/v1/invoke"`
(`cli/lib/transport.ml:111`). Every read command goes through it:

| command | thread-api method | source |
|---|---|---|
| `query` | `q` | `cli/lib/query.ml:900` |
| `search block\|page\|property\|tag` | `q` | `cli/lib/search.ml:231` |
| `show` | `pull`, `q`, `get-block-refs`, `get-block-parents` | `cli/lib/show.ml:458,620,639,673,1533` |
| `list page\|tag\|property\|task\|node` | `cli-list-*` | `cli/lib/list_command.ml:920-932` |

**[V]** — grepped `Transport.` across `lib/search.ml lib/list_command.ml lib/show.ml`.

Server side, `/v1/invoke` does exactly three things before dispatching
(`src/main/frontend/worker/db_worker_node.cljs:386-408`):

1. `repo-error` — checks the first arg is a repo string matching the server's
   `bound-repo`, else 400/409 (`db_worker_node.cljs:245-265`). **Graph-level
   scoping, nothing finer.**
2. If the method is in `write-methods`, assert the file lock
   (`db_worker_node.cljs:228-236`).
3. `<invoke!` → the worker proxy.

`write-methods` is `#{transact import-db-binary backup-db-sqlite import-edn
unsafe-unlink-db search-upsert-blocks search-delete-blocks search-truncate-tables}`
(`db_worker_node.cljs:228-236`). **[V]**

There are **113** `def-thread-api` methods across `src/main/`. **[V]** Any
allowlist must account for the full-graph exfiltration ones:
`export-db-binary`, `export-edn`, `export-get-all-page->content`,
`export-get-debug-datoms`, `datoms`, `get-initial-data`, `build-graph`.

---

## 2. Filter / hook points

### 2.1 `cli.edn` — complete key list, none of them filter

Parsed in `cli/lib/cli_config.ml`. Keys actually read from the file:

`graph`, `root-dir`, `ws-url`, `http-base`, `auth-path`, `id-token`,
`access-token`, `refresh-token`, `timeout-ms`, `login-timeout-ms`,
`logout-timeout-ms`, `output-format` / `output`,
`list-title-max-display-width` (`cli/lib/cli_config.ml:307-441`);
plus `custom-queries` (`cli/lib/query.ml:611-623`),
`codex-bin` and `agent-bridge-process-once?` (`cli/lib/agent.ml:296-302`),
and OAuth keys `oauth-domain`/`domain`, `oauth-client-id`/`client-id`,
`oauth-scope`/`scope` (`cli/lib/auth_state.ml:245-301`). **[V]**

`sanitize_file_config` strips only `auth-token`, `retries`, `e2ee-password`
(`cli/lib/cli_config.ml:154-163`) — secret hygiene, not access control. **[V]**

Grepping `cli/lib/` for `allowlist|denylist|permission|acl|scope-filter|redact`
finds only auth-secret redaction (`cli/lib/format_types.ml:73-98`) and
filesystem-permission errors. **No policy hook exists.** **[V]**

`~/logseq/cli.edn` does not currently exist on this machine. **[V]**

### 2.2 `custom-queries` — the only real (and weak) extension point

`cli.edn` may define `{:custom-queries {my-query {:query [...] :doc "..." :inputs [...]}}}`,
merged with built-ins by `list_queries` (`cli/lib/query.ml:611-637`) and
reachable via `logseq query --name my-query --inputs '[...]'`.

This is **purely additive**. It cannot restrict `--query`, and `--query` and
`--name` are mutually exclusive but both always available
(`cli/lib/query.ml:775-800`). Useful for *ergonomics* — shipping a
`creative-scope` query an agent is told to use — but zero enforcement. **[I from
code; the merge path is [V] via `query list`.]**

### 2.3 Query validation is a single anti-footgun check

`validate_query` (`cli/lib/query.ml:653-680`) rejects exactly one thing:
`:db/id` used as a datom attribute in `:where`. Nothing else is inspected. **[V]**

### 2.4 Result postprocessing exists but is cosmetic

`cli/lib/search.ml:196-202` (`normalize_items`) drops recycled/deleted items and
projects to `{db/id, db/ident, block/title}`. `cli/lib/query.ml:894-905` does
**no** postprocessing — the raw `d/q` result is wrapped in `{:result …}` and
printed. **[V]**

### 2.5 The worker does no filtering at all

```clojure
(def-thread-api :thread-api/q
  [repo inputs]
  (when-let [conn (worker-state/get-datascript-conn repo)]
    (apply d/q (first inputs) @conn (rest inputs))))
```
— `src/main/frontend/worker/db_core.cljs:853-856`. **[V]** Bare `d/q`, whole
database, no `d/filter`, no entity predicate. Same for `:thread-api/datoms`
(`db_core.cljs:858-863`) and `:thread-api/pull` (`db_core.cljs:865-874`).

### 2.6 The one usable hook: `LOGSEQ_CLI_BASE_URL`

`cli_config.ml:307` reads `LOGSEQ_CLI_BASE_URL` into `config.base_url`. Then
`Server_runtime.ensure_server` **short-circuits on it**:

```ocaml
let ensure_server config repo ~create_empty_db =
  match config.Cli_config.base_url with
  | Some base_url ->
      Cli_effect.pure (Ok { Transport.base_url; timeout_span = …; … })
  | None -> (* discover / spawn a real db-worker-node *)
```
— `cli/lib/server_runtime.ml:470-480`. **[V]** Server discovery, lock checks and
spawn logic are all skipped; 100% of thread-api traffic goes to whatever URL you
name.

**Verified end to end.** I wrote a ~30-line Node reverse proxy on `127.0.0.1:9911`
forwarding to `http://127.0.0.1:58944`, then:

```
$ export LOGSEQ_CLI_BASE_URL=http://127.0.0.1:9911
$ logseq query --graph Logseq-DB-Aurelius --output edn \
    --query '[:find (pull ?b [:db/id :block/title]) :in $ ?tag % :where (tags ?b ?tag)]' \
    --inputs '[["creative"]]'
{:status :ok :data {:result ([{:block/title "This morning I feel confident…" :db/id 57452}])}}
```

Proxy log:
```
[proxy] listening 9911 -> http://127.0.0.1:58944
[proxy] path=/v1/invoke method=thread-api/q
```

And blocking works:
```
$ curl -X POST http://127.0.0.1:9911/v1/invoke -H 'Content-Type: application/json' \
    -d '{"method":"thread-api/transact","argsTransit":"[]"}'
{"ok":false,"error":{"code":"blocked-by-proxy","message":"writes blocked"}}
HTTP 403
```
**[V]** The proxy was stopped afterwards; the graph was never written to.

The proxy sees `method` in plaintext JSON. `argsTransit` and the response
`resultTransit` are transit-encoded strings (`ldb/write-transit-str`,
`db_worker_node.cljs:369,404`), so **rewriting the incoming query is far cheaper
than filtering the outgoing result set** — you only need to parse transit if you
post-filter. Practical design: allowlist `method`, and for `thread-api/q`
either (a) require the query to be one of a fixed set you ship, or (b) wrap the
user's `:where` in your scope predicate before forwarding.

---

## 3. Tag representation in the DB schema

### 3.1 `:block/tags` and `:block/refs` are both set

Schema (`deps/db/src/logseq/db/frontend/schema.cljs:69-75`): **[V]**
```clojure
:block/refs {:db/valueType :db.type/ref :db/cardinality :db.cardinality/many}
:block/tags {:db/valueType :db.type/ref :db/cardinality :db.cardinality/many}
```

The outliner pipeline folds tags into refs when recomputing refs
(`deps/outliner/src/logseq/outliner/pipeline.cljs:126-136`): **[V]**
```clojure
(->> (concat (map ref->eid (:block/tags block))
             (when-let [id (:db/id (:block/link block))] [id])
             property-refs content-refs)
     distinct …)
```

Confirmed live on the actual graph — block 57452, tagged `#creative` (tag entity
57474): **[V]**
```clojure
{:db/id 57452
 :block/tags [{:db/id 57474}]
 :block/refs [{:db/id 24} {:db/id 27714} {:db/id 57474}]   ; tag appears in refs too
 :block/parent {:db/id 57451} :block/page {:db/id 57450}}
```

So `:block/tags` is the precise attribute; `:block/refs` is a superset that also
contains link/property/content references. **Query `:block/tags`, not `:block/refs`,
for scoping** — otherwise a block that merely *mentions* `[[creative]]` slips in.

### 3.2 Tag ≡ class ≡ page

The tag itself is a full page entity: **[V]**
```clojure
{:db/id 57474 :block/name "creative" :block/title "creative"
 :db/ident :user.class/creative-Q0KPjJc4
 :block/tags [{:db/id 2}]                          ; :logseq.class/Tag
 :logseq.property.class/extends [{:db/id 1}]}      ; :logseq.class/Root
```

There is no `:logseq.property/*` attribute involved in tagging. `:logseq.property/*`
attributes are user/system *properties* (`deps/db/src/logseq/db/frontend/property.cljs`);
tagging is exclusively `:block/tags`. **[V]**

### 3.3 Tagging a block vs. a page vs. class instance-of — all the same attribute

- **Tagging a block**: `:block/tags` on the block entity.
- **Tagging a page**: `:block/tags` on the page entity (pages are blocks with
  `:block/name`).
- **"Instance of a class"**: identical — `:block/tags` pointing at an entity
  which itself carries `:block/tags :logseq.class/Tag`.
  Class *hierarchy* is a separate attribute, `:logseq.property.class/extends`
  (see the `class-extends` rule, `rules.cljc:14-19`). **[V]**

Consequence: **a page tagged `#creative` and a block tagged `#creative` are
indistinguishable at the schema level**, and `list-nodes`/queries treat them the
same.

### 3.4 Inheritance: NO — verified in source

**Child blocks do not inherit a parent block's tags.** **[V]** `:block/tags` is a
plain per-entity attribute; nothing in `deps/outliner/src/logseq/outliner/core.cljs`
or `pipeline.cljs` propagates it downward.

**Blocks on a tagged page do not inherit the page's tags.** **[V]** Proof from the
shipped rule set: the `between` rule has to make the page hop *explicitly* —
```clojure
[(between ?b ?start ?end)
 [?b :block/page ?p] [?p :block/tags :logseq.class/Journal] …]
```
— `deps/db/src/logseq/db/frontend/rules.cljc:95-99`. If page tags were inherited,
`[?b :block/tags :logseq.class/Journal]` would suffice.

**The only inheritance that exists is on the tag side**, via `class-extends`: the
`tags` rule matches a block tagged with any *subclass* of the requested tag —
```clojure
[(tags ?b ?tags)
 [(identity ?tags) [?spec ...]]
 (tag-spec->tag ?tag ?spec)
 [?b :block/tags ?tc]
 (or [(= ?tag ?tc)] (class-extends ?tag ?tc))
 [(missing? $ ?b :block/link)]]
```
— `rules.cljc:282-294`. **[V]** So `#creative` automatically covers
`#fiction`/`#songwriting` *if* those tags are declared to extend `creative`.
That is a genuinely useful lever.

Confirmed empirically: `(tags ?b ["creative"])` returned exactly **one** block
(57452) even though 12 of its descendants exist. **[V]**

### 3.5 `list node --tags` — native but shallow

`logseq list node --tags creative` works and uses direct `:block/tags` db/id set
membership with AND semantics, no `class-extends`, no ancestry:

```clojure
(defn- has-all-tag-ids? [entity tag-ids]
  (if (seq tag-ids)
    (let [node-tag-ids (->> (:block/tags entity) (map :db/id) set)]
      (every? node-tag-ids tag-ids))
    true))
```
— `src/main/logseq/cli/common/db_worker.cljs:133-139`, used by `list-nodes`
(`db_worker.cljs:161-170`), exposed as `:thread-api/cli-list-nodes`
(`src/main/frontend/worker/db_core.cljs:1665-1668`). **[V]** Running it on the
live graph returned the same single block 57452. **[V]**

### 3.6 "Private tags" is a red herring

`deps/db/src/logseq/db/frontend/class.cljs:123-127` defines `private-tags` as
built-in classes users shouldn't apply directly (`:logseq.class/Page`,
`:logseq.class/Property`, `:logseq.class/Tag`, `:logseq.class/Asset`,
`:logseq.class/Journal`, `:logseq.class/Whiteboard`, `:logseq.class/Pdf-annotation`).
Likewise `:logseq.property/public?` (`property.cljs:49`) controls whether a
*property* is user-assignable and whether the simple-query rules will surface it
(`rules.cljc:224-250`). **Neither is an access-control mechanism for content.** **[V]**

---

## 4. Datascript query capability

### 4.1 Yes — recursive ancestry is a shipped rule

`deps/db/src/logseq/db/frontend/rules.cljc:7-12`: **[V]**
```clojure
:parent
'[[(parent ?p ?c) [?c :block/parent ?p]]
  [(parent ?p ?c) [?t :block/parent ?p] (parent ?t ?c)]]
```
`(parent ?p ?c)` = `?p` is an ancestor of `?c` at any depth.

And `has-ref` already bakes in ancestor refs (`rules.cljc:31-35`): **[V]**
```clojure
:has-ref
'[[(has-ref ?b ?r) [?b :block/refs ?r]]
  [(has-ref ?b ?r) (parent ?p ?b) [?p :block/refs ?r]]]
```
Careful: this matches `:block/refs`, so it fires on mere `[[creative]]` mentions,
not just tags (§3.1).

### 4.2 Rule names available to `logseq query`

The CLI embeds a verbatim copy of `db-query-dsl-rules` at
`cli/lib/query.ml:505-552`, matching `rules.cljc:75-306`. Rule names: **[V]**

`parent`, `class-extends`, `alias`, `self-ref`, `has-ref`, `page-ref`,
`block-content`, `page`, `between`, `ref->val`, `property-missing-value`,
`scalar-property-value`, `scalar-property-value-with-default`,
`ref-property-value`, `ref-property-value-with-default`,
`object-has-class-property?`, `has-property-or-object-property?`,
`has-simple-query-property`, `has-private-simple-query-property`, `has-property`,
`scalar-property`, `scalar-property-with-default`, `ref-property`,
`ref-property-with-default`, `private-scalar-property`,
`private-scalar-property-with-default`, `private-ref-property`,
`private-ref-property-with-default`, `property`, `tag-spec->tag`, `tags`,
`task`, `priority`.

`tag-spec->tag` accepts an entity id (number), a `:block/title` string, or a
`:db/ident` keyword (`rules.cljc:266-278`) — so `--inputs '[["creative"]]'`,
`'[[57474]]'` and `'[[:user.class/creative-Q0KPjJc4]]'` all work. **[V for the
string form.]**

### 4.3 How `%` and `--inputs` interact — with a gotcha

`logseq query` accepts `--inputs <edn-vector>`, positionally bound to `:in`.
`query_args` (`cli/lib/query.ml:770-773`): **[V]**
```ocaml
let query_args query inputs =
  let args = Vec.push_front inputs query in
  if query_in_ends_with_percent query then Vec.push_back args db_query_dsl_rules
  else args
```

- If `:in` **ends with `%`**, the CLI silently appends its built-in rule set. You
  get the rules for free — and **you cannot supply your own**:
  ```
  $ logseq query … --query '[:find ?b :in $ % :where (creative? ?b)]' \
      --inputs '[[[(creative? ?b) [?b :block/tags 57474]]]]'
  Failure(Extra inputs passed, expected: [$ %], got: 3)
  ```
  **[V]**
- **Workaround: put `%` anywhere but last.** Then no auto-append happens and your
  rules are used:
  ```
  $ logseq query --graph Logseq-DB-Aurelius --output edn \
      --query '[:find ?b :in $ % ?dummy :where (creative? ?b)]' \
      --inputs '[[[(creative? ?b) [?b :block/tags 57474]]] 1]'
  {:status :ok :data {:result #{[57452]}}}
  ```
  **[V]** (This behaviour is documented nowhere; it falls out of
  `query_in_ends_with_percent`, `cli/lib/query.ml:747-768`.)

### 4.4 Working "block-or-ancestor tagged #creative" query — verified

```bash
logseq query --graph Logseq-DB-Aurelius --output edn \
  --query '[:find (pull ?b [:db/id :block/title])
            :in $ ?tag %
            :where (or-join [?b ?tag]
                     (tags ?b ?tag)
                     (and (parent ?p ?b) (tags ?p ?tag)))]' \
  --inputs '[["creative"]]'
```
Returned 13 blocks — the tagged block plus all of its descendants. **[V]** With
`(tags ?b ?tag)` alone it returned 1. This is the scope predicate to build on.

To also include everything on a page tagged `#creative`, add a third branch:
`(and [?b :block/page ?pg] (tags ?pg ?tag))`. **[I — pattern taken from the
`between` rule, `rules.cljc:95-99`; not executed.]**

---

## 5. What actually works, ranked

1. **Filtering reverse proxy in front of `/v1/invoke`, selected via
   `LOGSEQ_CLI_BASE_URL`.** The only place with real enforcement. Allowlist
   methods, rewrite/validate `thread-api/q` queries, 403 everything else
   (especially the six `export-*`/`datoms`/`build-graph` exfil methods). Give the
   agent an environment where `LOGSEQ_CLI_BASE_URL` is set and it cannot see the
   real port. **Caveat: the real server is on a known localhost port and
   `logseq server list` prints it** (§1.3) — a determined agent can bypass the
   proxy by unsetting the env var. This is a guardrail, not a sandbox. **[V]**
2. **A `custom-queries` entry in `cli.edn` named e.g. `creative-scope`**, holding
   the §4.4 query, plus a skill/prompt instructing the agent to use
   `--name creative-scope`. Zero enforcement, but it makes the correct path the
   easy path. **[I]**
3. **`class-extends` hierarchy**: declare `#fiction`, `#songwriting` etc. to
   extend `#creative` so a single `(tags ?b ["creative"])` covers them all. **[V,
   rule verified; hierarchy not set up on this graph.]**
4. **A separate graph.** `repo-error` (`db_worker_node.cljs:245-265`) is the only
   isolation Logseq actually enforces, and it is per-graph. Explicitly ruled out
   by the user's own notes in the graph, but it is the only thing that is
   genuinely airtight without new code. **[V]**

## 6. Dead ends

- `cli.edn` filter/predicate/hook key — **does not exist**. Only the keys in §2.1. **[V]**
- Middleware / interceptor in the CLI query path — **does not exist**; the only
  postprocessing is search result projection and secret redaction. **[V]**
- Worker-side filtering — **does not exist**; `thread-api/q` is bare `d/q`. **[V]**
- `:logseq.property/public?` / `private-tags` as content ACLs — **not ACLs**; they
  gate UI affordances and property pickers. **[V]**
- `logseq agent bridge` as a scoping surface — it is an outbound Codex dispatcher
  with zero options and prompt-only "safety". **[V]**
- MCP server — **none in this codebase**. **[V]**
- Supplying custom rules when `:in` ends with `%` — **impossible**; use the
  §4.3 `%`-not-last workaround. **[V]**
- `db-sync grant-graph-access` (`cli/lib/transport.ml:185-190`) — remote sync
  sharing, per-graph, not per-tag. **[I]**

---

## Sources

Logseq source tree, `E:\Hume General\Repos\logseq-source`:

- `cli/lib/agent.ml:8, 52-54, 199-222, 296-306, 989-1060, 2251+`
- `cli/lib/auth_state.ml:245-301`
- `cli/lib/cli_config.ml:154-163, 244, 307, 441`
- `cli/lib/format_types.ml:73-98`
- `cli/lib/list_command.ml:920-932`
- `cli/lib/query.ml:505-552, 611-637, 653-680, 747-773, 775-800, 879-905`
- `cli/lib/search.ml:196-202, 224-240`
- `cli/lib/server_runtime.ml:415-430, 470-480`
- `cli/lib/show.ml:458, 620, 639, 673, 1533`
- `cli/lib/transport.ml:92-118, 185-190, 255-258`
- `deps/db/src/logseq/db/frontend/class.cljs:118-146`
- `deps/db/src/logseq/db/frontend/property.cljs:28-49`
- `deps/db/src/logseq/db/frontend/rules.cljc:1-35, 75-99, 224-306`
- `deps/db/src/logseq/db/frontend/schema.cljs:56-100`
- `deps/outliner/src/logseq/outliner/pipeline.cljs:110-136`
- `deps/outliner/src/logseq/outliner/property.cljs:69-98`
- `src/main/frontend/worker/db_core.cljs:847-874, 1660-1668`
- `src/main/frontend/worker/db_worker_node.cljs:228-265, 333-420`
- `src/main/logseq/cli/common/db_worker.cljs:112-170`

Installed CLI self-documentation (run 2026-08-23):
`logseq --help`, `logseq agent --help`, `logseq agent bridge --help`,
`logseq skill --help`, `logseq skill show`, `logseq server --help`,
`logseq server start --help`, `logseq server list`, `logseq query --help`,
`logseq search block --help`, `logseq list node|page --help`,
`logseq list tag --graph Logseq-DB-Aurelius`, and the `logseq query` runs quoted
inline above.

---

## 7. CORRECTION: the Electron API server and its MCP endpoint

Investigated 2026-08-23, after Ethan pointed at the app's "API" menu. §1.3's
claim that there is "no MCP server in the codebase" was **wrong**. The two files
it dismissed as UI components are the feature. All facts below are **[V]** from
source.

### 7.1 Architecture

A Fastify server in the **Electron main process**
(`src/electron/electron/server.cljs`), default `127.0.0.1:12315`
(`server.cljs:21`), both host and port configurable via `:server/host` /
`:server/port`.

Routes (`server.cljs:157-170`):

| Route | Purpose |
|---|---|
| `GET /` | Self-documenting HTML page, `resources/docs/api_server.html` (30 KB). **No auth.** |
| `POST /api` | General RPC into the renderer's exported API. |
| `POST\|GET\|DELETE /mcp` | MCP Streamable HTTP transport. Registered only when `:server/mcp-enabled?`. |

Requests do not touch the database directly. `invoke-logseq-api!`
(`server.cljs:100-108`) sends an `:invokeLogseqAPI` IPC message to the renderer
window and awaits a reply — so the API surface *is* the plugin API.

### 7.2 There IS an auth boundary — unlike the CLI path

`api-pre-handler!` is a Fastify **`preHandler` hook** registered for every route
(`server.cljs:88-99`, `server.cljs:161`). It exempts `/` and otherwise calls
`validate-auth-token` on the `Authorization` header.

```clojure
(defn- validate-auth-token [token]
  (let [token (string/replace token "Bearer " "")]
    (when-let [valid-tokens (cfgs/get-item :server/tokens)]
      (when (or (string/blank? token)
                (not (some #(or (= % token) (= (:value %) token)) valid-tokens)))
        (throw (js/Error. "Access Denied!"))))))
```
— `server.cljs:81-88`

Two behaviours worth pinning:
- `:server/tokens` **nil** → `when-let` short-circuits → **auth entirely skipped,
  server wide open**.
- `:server/tokens` **`[]`** → truthy in CLJS → every token fails → **deny all**.

So configuring at least one token turns this into a genuine boundary, not a
guardrail. This is the single most important difference from the CLI path.

### 7.3 Tokens are already named — the name is just ignored

The tokens panel edits `{:name … :value …}` maps and can generate values
(`src/main/frontend/components/server.cljs:24-46`). But `validate-auth-token`
only tests **membership**; it never reads `:name` and returns nothing to the
handler. A per-principal scoping hook is therefore half-built: the data model
distinguishes callers, the enforcement does not.

### 7.4 The MCP tool set is small, fixed, and write-capable

Six tools, `src/electron/electron/mcp_server.cljs:119-210`:

| Tool | Underlying API |
|---|---|
| `listPages` | `logseq.cli.listPages` |
| `getPage` | `logseq.cli.getPageData` |
| `listTags` | `logseq.cli.listTags` |
| `listProperties` | `logseq.cli.listProperties` |
| `searchBlocks` | `logseq.app.search` |
| `upsertNodes` | `logseq.cli.upsertNodes` — **writes** |

No arbitrary-Datascript tool. That is good news: six known response shapes are
far more tractable to filter than a bare `d/q`.

### 7.5 `/api` is much wider than `/mcp`

`resolve-real-api-method` (`server.cljs:72-79`) accepts **any** string beginning
`logseq.` and rewrites `logseq.<ns>.<method>` → `<ns>@<method>`. So `/api`
exposes the renderer's whole exported API (`src/main/logseq/api.cljs`), not the
six MCP tools. **Filtering `/mcp` while leaving `/api` reachable accomplishes
nothing.**

### 7.6 Plugins cannot gate any of this

No interception, middleware, or before-request hook exists in the plugin API
(`libs/src/*.ts` — grepped for `beforeRequest|interceptor|middleware|onBeforeApi`,
zero hits). Plugins are consumers. The server also lives in the main process,
which plugin code never reaches. **A plugin cannot implement the filter.**

### 7.7 Revised inventory of agent-facing doors

1. `POST /api` — Electron, token-gated, whole plugin API.
2. `POST /mcp` — Electron, token-gated, six tools, off unless enabled.
3. `POST /v1/invoke` — db-worker-node, used by the `logseq` CLI, **no auth at
   all** (§1.4). Independent of 1 and 2.

Any design must state which doors it covers. Door 3 is what the CLI uses and is
unauthenticated, so covering only 1 and 2 leaves the CLI as an open bypass.

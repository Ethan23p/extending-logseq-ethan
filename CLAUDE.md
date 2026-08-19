# Logseq-Tooling

Workspace for building Logseq extensions against the local DB graph.

## Environment

Paths and graph names drift. Re-derive them rather than trusting this section:

| What | How to check |
| --- | --- |
| Which graphs exist | `logseq graph list` |
| Where the CLI really lives | `node -e "import('./src/cli-bin.mjs').then(m=>console.log(m.resolveLogseq()))"` |

As of 2026-08-19: the desktop app is at `C:\Logseq-DB-app`, the source checkout
is `E:\Hume General\Repos\logseq-source`, and `graph list` shows
`Logseq-DB-Aurelius` (the default target) and `Logseq-MD-Desktop`. An older note
recorded `Logseq-DB-Desktop-Epictetus` as the default; it no longer exists,
which is why the command matters more than the name.

The `logseq` on PATH is a `.cmd` shim that runs the Electron binary in node
mode. `execFile` cannot spawn it directly, and routing through a shell mangles
EDN arguments — `src/cli-bin.mjs` parses the shim to recover the real argv.

## Reference material — read before guessing

Official docs in the source checkout, in order of usefulness:

- `libs/guides/` — plugin SDK guides (`commands_api_guide.md`,
  `db_properties_guide.md`, `db_properties_references.md`, `db_query_guide.md`)
- `docs/cli/logseq-cli.md` — CLI reference
- `.agents/skills/logseq-cli/SKILL.md` — Logseq's own agent skill for the CLI
- `docs/agent-guide/` — design docs, including `logseq agent bridge`

The CLI skill's rule holds here: **never memorise command options.** Check live
with `logseq <command> --help` and `logseq example <command>`.

## Hard-won facts about the DB graph

Each of these is proven by a matching check in `scripts/verify-facts.mjs`.
**Do not trust this list — run it:**

```bash
npm run verify:facts
```

It builds a scratch graph, asserts all six, and deletes it. A FAIL means the CLI
changed and the fact below is stale; fix the doc, not the test. Nothing here
touches a real graph.

1. **User property idents carry a random suffix**
   (`user.property/People-jOJMPItJ`). Resolve idents by display name at runtime;
   never hardcode them.

2. **`[[Name]]` inside a *default* property is literal text.** It creates no
   reference — the value entity gets `:block/title "[[Name]]"` and no
   `:block/refs`. Only a `node` property makes a real link.

3. **`--type node` works, even though `upsert property --help` omits it.** The
   help lists only `default|number|date|checkbox|url`; `node` is accepted anyway
   and yields a genuine node property. There is no CLI/SDK gap here.

4. **Node property values are page `db/id`s** — a bare number, or a vector of
   them. The value resolves to the page entity and creates a real `:block/refs`
   entry, which is what makes it navigable.

5. **Date properties point at journal pages, not dates.** Creating a page titled
   `"Mar 14th, 2026"` auto-creates a journal page with
   `:block/journal-day 20260314`; the date property references its id. A string
   or an int fails with `should be a journal date`.

6. **Failure text may land on stdout OR stderr, and the exit code varies.**
   Read both streams and parse for `Failure(...)` / `Error (...)`.

7. **Write one property per `--update-properties` call.** Putting a node
   property in the same map as any other property stores the value correctly but
   silently skips `:block/refs` — so the block never appears in the referenced
   page's linked references. Set properties on an already-created block, one
   call each. This is the most expensive fact here to get wrong: `logseq show`
   renders a mixed write as completely correct, and only a `:block/refs` query
   reveals the missing edges.

**Scratch graphs are free.** `logseq graph create --graph scratch` is instant.
Test writes there, never against a real graph.

### A caution about `--help`

Fact 3 was originally recorded here as the opposite — "the CLI cannot create
node-type properties" — because `--help` said so and that went unquestioned. It
cost a pointless manual setup step in the README. The CLI's own skill says to
check options with `--help`; that is necessary but not sufficient. **`--help` is
a claim about behaviour, not the behaviour.** For anything load-bearing, prove
it against a scratch graph.

## Agent SDK notes

- Auth is `CLAUDE_CODE_OAUTH_TOKEN` in `.env` (from `claude setup-token`).
  `.env` is gitignored. Never print its contents.
- **When running inside a Claude Code session**, the session exports
  `ANTHROPIC_BASE_URL` and a set of `CLAUDE_CODE_*` vars that wire a child to
  the host's auth proxy. `src/auth.mjs` scrubs these before any SDK call.
  Without that, the spawned child exits 1 with no diagnostics.
- **Track the SDK's real latest version**, don't guess a range. `^0.1.0` resolved
  to 0.1.77 while latest was 0.3.235, and 0.1.x had a `tool_use ids must be
  unique` bug that broke every multi-turn tool loop on its second API call.
  Check with `npm view @anthropic-ai/claude-agent-sdk version`.
- **Debug the SDK by printing the whole message stream**, not the exit code.
  That bug surfaced only as message *content*, alongside
  `result.subtype === "success"` — the process exit code and stderr said
  nothing. Three rounds of option-bisection found nothing; one loop printing
  every message found it immediately.

## Extraction notes

- Fetch-blocked sites (YouTube, X, paywalls) must fall back to one web search.
  Without that instruction the agent retries the fetch until it exhausts
  `maxTurns` and returns nothing.
- `youtu.be/<id>` is canonicalised to the full watch URL before extraction; a
  bare share link is much harder to identify. Tracking params are stripped.

## Layout

```
src/cli-bin.mjs   resolve the logseq CLI into a spawnable argv
src/graph.mjs     thin wrapper over the CLI (pages, properties, blocks)
src/auth.mjs      environment prep for nested Agent SDK calls
src/enrich.mjs    URL -> {title, url, people, published} via the Agent SDK
src/link.mjs      /link entry point
```

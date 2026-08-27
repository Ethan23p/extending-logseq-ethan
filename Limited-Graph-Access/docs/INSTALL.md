# Wiring the scoped proxy into Claude Code

Three settings entries and one environment variable. Nothing here modifies
Logseq, and nothing rewrites a command — see ADR-0002 for why that matters.

## What the pieces do

| Piece | Role |
| --- | --- |
| `src/proxy.js` | The scoping proxy. Listens on `127.0.0.1:45180`, forwards to the real db-worker, redacts reads, gates writes. |
| `bin/ensure-proxy.js` | `PreToolUse` hook. Starts the proxy if a `logseq` call is about to run and nothing is listening. |
| `bin/report-withheld.js` | `PostToolUse` hook. Turns "N results withheld" into stderr the agent actually reads. |
| `LOGSEQ_CLI_BASE_URL` | Points the CLI at the proxy instead of the db-worker it would otherwise discover. |

## Settings

In `.claude/settings.json` (project) or `~/.claude/settings.json` (all
sessions). Substitute the absolute path to this repo.

```json
{
  "env": {
    "LOGSEQ_CLI_BASE_URL": "http://127.0.0.1:45180"
  },
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "node \"E:/Hume General/Repos/Logseq-Tooling/Limited-Graph-Access/bin/ensure-proxy.js\""
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "node \"E:/Hume General/Repos/Logseq-Tooling/Limited-Graph-Access/bin/report-withheld.js\""
          }
        ]
      }
    ]
  }
}
```

Both hooks return immediately for any command that does not mention `logseq`,
so matching all Bash calls costs a process spawn and nothing else.

## Verifying it took

```bash
curl -s http://127.0.0.1:45180/scope-health
```

`{"ok":true,"scopeSize":3480,...}` means the proxy is up and has computed a
scope set. `scopeSize: null` means it is up but has not served a read yet —
run any `logseq query` and check again. Connection refused means the hook has
not fired; it only starts the proxy when a `logseq` command is about to run.

To confirm the CLI is actually going through it rather than around it, ask for
something you know is out of scope and watch for the withheld notice.

## The environment variable applies to every CLI call

`LOGSEQ_CLI_BASE_URL` is read by `Server_runtime.ensure_server`, which
short-circuits discovery entirely when it is set. Anything inheriting this
environment — including a terminal you launch from a Claude Code session — talks
to the proxy. That is the intended blast radius, but it is worth knowing before
debugging a "missing" page by hand.

To bypass deliberately, unset it for the one call:

```bash
env -u LOGSEQ_CLI_BASE_URL logseq query --graph Logseq-DB-Aurelius --query '...'
```

## Changing the policy

`src/config.js`. This describes the **v0.1 code as it runs today**; the names
change in the v0.2 rework (`allowTags`/`denyTags` → `inclusionTargets`/
`exclusionTargets`, `denyNodes` deleted — see
[v0.2/MODEL.md](v0.2/MODEL.md)). `allowTags` and `denyTags` are matched by
node title, `denyNodes` by entity id. The proxy recomputes on the next call after
`:block/updated-at` moves, so a re-tag in the app takes effect without a
restart — but a *config* change needs the proxy killed, since it is read once
at startup.

The workspace root is handled separately and does not belong in `allowTags`:
`workspaceRootTag` seeds the scope set by title, so the workspace is always
readable. It has to be. `upsert block --target-id` resolves its target with a
read first, and a redacted read surfaces as `target-not-found` before the write
gate ever sees the call.

## Running the tests

```bash
npm test
```

The parity and integration suites need the graph reachable and skip themselves
loudly on stderr if it is not — a green run with `[parity] skipping` in the
output has tested less than it looks like.

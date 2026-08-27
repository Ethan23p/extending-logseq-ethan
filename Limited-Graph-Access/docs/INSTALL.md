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

Put these in a settings file scoped to where you want the scoping — not in
`~/.claude/settings.json`, which would also scope the sessions that develop this
proxy. See [TESTRUN.md](TESTRUN.md).

## Verifying it took

```bash
node tools/snapshot.js path/to/.claude/settings.json
```

Reports the graph, the proxy, the included count, the contents of the workspace,
any pending withholding notice, and whether that settings file actually carries
all three pieces with paths that resolve. It reads the graph *unproxied* on
purpose — it is a tool for the person, not for the agent.

For the proxy alone:

```bash
curl -s http://127.0.0.1:45180/scope-health
```

`{"ok":true,"includedCount":333,...}` means the proxy is up and has computed an
included set. `includedCount: null` means it is up but has not served a read yet
— run any `logseq query` and check again. Connection refused means the hook has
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

`src/config.js`. Three sets of node titles — `inclusionTargets`,
`exclusionTargets`, `workspaceTargets` — each resolved at startup and widened
through `extends`, so a tag extending `creative` counts as `creative`. The proxy
recomputes on the next call after `:block/updated-at` moves, so associating a
node in the app takes effect without a restart; a *config* change needs the
proxy killed, since the file is read once at startup.

`workspaceTargets` is not just another inclusion set. It seeds the included set
by title — the workspace has to be readable, because `upsert block --target-id`
resolves its target with a read first, and a redacted read surfaces as
`target-not-found` before the write gate ever sees the call. It is also the write
rule, and there it matches `:block/tags` and containment rather than
`:block/refs`: merely mentioning the workspace must not make a node writable.

`readMethods` is the read surface, default-deny. A method absent from it is
refused rather than forwarded, so adding a capability means adding a line here
along with the pattern it should be filtered by.

## Running the tests

```bash
npm test
```

The parity and integration suites need the graph reachable and skip themselves
loudly on stderr if it is not — a green run with `[parity] skipping` in the
output has tested less than it looks like.

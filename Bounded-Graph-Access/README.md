# Bounded-Graph-Access

Gives an agent access to part of a Logseq graph by bounding what the CLI
returns, rather than by constraining what it is asked.

Input is unfettered — every command, every flag, every composition works
unchanged. What comes back is compared against an allowed set, and anything
outside it is withheld in place, leaving ids and structure visible so the
graph never appears smaller than it is. Each withheld id is labeled with why:
**not included** (never pulled into scope — no decision implied) or
**excluded** (sits under a deliberate exclude tag). An agent that can see the
shape of the boundary reasons better around it than one staring at a hole.

Writes are the mirror image: a write names its target in argv, so it is
checked before it runs and declined if it falls outside the workspace.

See [PLAN.md](PLAN.md) for the design and for the approaches already ruled out.

## Requirements

- Node 18+ (developed against 22).
- The Logseq CLI installed. The real binary is located by config, defaulting to
  the paths that `WindowsApps/logseq.cmd` uses.

## Install

```bash
./install.sh
```

Seven stages, each confirmed before it acts: preflight, configure what is
visible, back up the existing shim, install the entry points, put the directory
ahead of WindowsApps on the Windows PATH, verify, and optionally add the bypass
guard. It remembers your answers, so a re-run offers them back as defaults, and
it stamps the exact removal command into both entry points — see
[Uninstall](#uninstall).

Run it from Git Bash — it needs `cygpath`, and it shells out to PowerShell for
the one step that has to happen on the Windows side.

**Install from where the package will permanently live.** The installer points
the entry points at whatever directory it was run from; it never copies itself
anywhere. So run it from a clone parked at a stable path, not from a scratch
checkout and not from a directory you copied by hand — a copy has no way to
tell you it has fallen behind, and the entry points will keep aiming at it.

```bash
git clone <this repo> ~/bounded-graph-access
cd ~/bounded-graph-access/Bounded-Graph-Access && ./install.sh
```

Upgrading is then `git -C ~/bounded-graph-access pull`, with nothing to re-point.

<details>
<summary>Or do it by hand</summary>

Installation replaces the `logseq` on your PATH, so every call on the machine
goes through the boundary afterwards.

**1. Put the package somewhere permanent** — anywhere outside a temporary
checkout. `%USERPROFILE%\bounded-graph-access` works.

**2. Back up the existing shim, if you have one.**

```bash
cp ~/bin/logseq ~/bin/logseq.bak
```

**3. Point `~/bin/logseq` at this package** (Git Bash entry point — bash has no
PATHEXT, so this file must stay extensionless):

```bash
printf '#!/usr/bin/env bash\nexec node "%s/src/main.js" "$@"\n' \
  "/c/Users/YOU/bounded-graph-access" > ~/bin/logseq
chmod +x ~/bin/logseq
```

**4. Add `~/bin/logseq.cmd`** (PowerShell and cmd entry point):

```bat
@echo off
node "C:\Users\YOU\bounded-graph-access\src\main.js" %*
```

**5. Put that directory ahead of WindowsApps on the Windows PATH.** Without
this, PowerShell resolves `logseq` straight to the real CLI and skips the
boundary entirely — Git Bash gets `~/bin` for free from its own profile, Windows
does not.

```powershell
[Environment]::SetEnvironmentVariable(
  'Path',
  'C:\Users\YOU\bin;' + [Environment]::GetEnvironmentVariable('Path', 'User'),
  'User')
```

Open a new terminal, then confirm both shells agree:

```
bash:       which logseq          → /c/Users/YOU/bin/logseq
powershell: (gcm logseq).Source   → C:\Users\YOU\bin\logseq.cmd
```

**6. Optionally add the bypass guard** to Claude Code settings. The shim only
sees calls that resolve `logseq` by name; this declines commands that reach the
real binary directly.

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          { "type": "command", "command": "node \"C:\\Users\\YOU\\bounded-graph-access\\hooks\\guard-logseq.js\"" }
        ]
      }
    ]
  }
}
```

</details>

## Configure

`install.sh` writes this for you. To do it by hand, copy `config.example.json`
to `config.json` **in this package's directory**, or point
`BOUNDED_GRAPH_ACCESS_CONFIG` at it. Every key is optional; defaults are in
`src/config.js`.

Config and cache both live beside the code and are gitignored, so a `git pull`
upgrade never touches either. An install predating this has its old
`~/.bounded-graph-access.json` copied forward on first run, with a note on
stderr.

| key | meaning |
|---|---|
| `graph` | the graph this boundary describes. Commands aimed elsewhere are declined. |
| `includeTags` | tags whose nodes are visible, along with everything beneath them, everything above them, and anything pointing at them |
| `excludeTags` | tags whose nodes, and all their descendants, are **excluded** — deny wins |
| `workspacePage` | page name (lowercased) whose subtree is writable, and readable |
| `activeProfile` / `profiles` | named postures; see below |
| `logseqExe` / `logseqCli` | the real CLI, called directly so the shim never re-enters itself |

### Profiles

A profile names one posture, and `activeProfile` picks it. The shim reads the
file fresh on every call, so switching takes effect immediately — and the shim
never writes this file itself, since Claude's own shell calls go through it.

```json
{
  "activeProfile": "creative",
  "profiles": {
    "creative": { "include": ["creative"], "exclude": ["private"] },
    "open":     { "include": "all",        "exclude": ["private"] }
  }
}
```

`"include": "all"` means everything except the exclude closure. Note that
`includeTags: []` does **not** say this — it yields workspace-only, the
opposite.

### What is visible

A node is visible if it carries an include tag, is the workspace page, or
**points at** one of those two — plus everything beneath any of those, and
everything above them as provenance. That third rule is what puts a journal
entry mentioning `[[Some Project]]` in scope: it is a child of the journal, not
of the project, so descending parents alone never reached it.

It is one hop. Pointing at a node that was itself admitted by pointing does not
admit you. Excludes are subtracted last and always win.

## Verify

```
logseq search block --content "<something outside the included set>"
```

Rows come back with their ids and `[not included]` (or `[excluded]`, for
anything under an exclude tag) in place of content, and `Count:` reports what
survived rather than what was found.

```
logseq upsert block --target-id <an id outside the workspace> --content "x"
```

Declined before it runs, with a message naming the rule, where this command
sits relative to it, and a command that works. Every decline carries one of
four prefixes — `out of bounds:`, `unsupported:`, `unknown target:` or
`unfilterable:` — saying which kind of wall it is.

Nothing here masks an upstream error: reads bail on a non-zero exit code before
filtering, and a declined write never reaches Logseq at all.

`logseq --help`, `logseq skill show`, `logseq example`, `logseq graph list` and
`logseq server list` all pass through untouched, so the CLI's own documentation
stays authoritative.

## Which install is live

Both entry points carry a stamp naming the package they point at and the commit
it sat on — and, right beneath it, the exact command to remove them — so one
`cat` answers all three questions:

```
$ cat ~/bin/logseq
#!/usr/bin/env bash
# Bounded-Graph-Access a1b2c3d - installed 2026-09-01 from C:/Users/YOU/bounded-graph-access
# Remove: bash "C:/Users/YOU/bounded-graph-access/Bounded-Graph-Access/uninstall.sh"
exec node "C:/Users/YOU/bounded-graph-access/Bounded-Graph-Access/src/main.js" "$@"
```

The same values go to `.install-state`, so a re-run of `install.sh` reports in
preflight when the package has moved since it was last installed. A `+dirty`
suffix means uncommitted changes were live at install time; `unknown (not a git
checkout)` means the package is a loose copy, and nothing can tell you its age.

## Costs, named

- **`--output edn` is declined** on filtered reads. There is no EDN parser here,
  and passing it unfiltered would be a hole. Use the default human output, or
  `--output json`.
- **Human-mode `query` is allowed only for aggregates.** Human `query` prints
  EDN; numbers describing the graph's shape pass, anything else is declined with
  a pointer to `--output json`.
- **Runs of withheld rows collapse.** Three or more consecutive flat withheld
  rows of the *same category* become one `… N not included …` (or `… N
  excluded …`) line; shorter runs, and a change of category mid-run, keep
  individual ids. Tree lines never collapse, since there the indentation
  carries meaning. Without this a broad search is thousands of markers burying
  a handful of results — a search for "Cass" goes from 1,362 lines to 10,
  holding all three real hits.
- **A node mentioning both an included and an excluded thing goes dark**, and
  takes the included mention with it. Pointing at an excluded node whose title
  *is* its content would render that content inline on an otherwise-allowed
  line, so the referring node is excluded too. Deny-wins working as specified;
  it renders as `[excluded]` rather than vanishing, so the agent sees a hole
  and can ask about it. Pointing at an excluded node that has a **name** is
  fine — names are not content.
- **Withheld table rows lose their trailing column padding.** The id column
  stays aligned; the rest does not. Cosmetic.
- **Warm cost is about a second**, spent on one query that checks whether the
  cached set is stale. A cold rebuild is roughly three.

## Limits

- A shim is a guardrail, not a sandbox. Calling the real binary by absolute path
  goes around it; the `PreToolUse` guard covers that within Claude Code only.
- **A shell alias or function outranks PATH entirely**, so either one silently
  defeats the shim while everything still looks correct. `which logseq` cannot
  see them — it is an external program that only searches PATH — and neither can
  a script, since aliases are not loaded in non-interactive bash. Check with
  `type -a logseq` in an interactive shell; `install.sh` reads the startup files
  directly. This is the failure mode to suspect first if reads come back
  unfiltered, especially in one shell but not another.
- Bounding the CLI leaves the db-worker HTTP server and the Electron API on
  12315 untouched. Three doors, one bounded — though the `PreToolUse` guard
  denies commands aimed at either of the other two, so within Claude Code all
  three are covered.
- **The guard reads command text, so it strips heredoc bodies before matching.**
  Otherwise writing a document *about* the guard through a shell heredoc trips
  it. A heredoc fed to an interpreter is executed rather than written, so those
  bodies are still scanned, as is any shape the stripper does not model. A
  bypass named inside an ordinary quoted string still matches — extending this
  to quoted strings means parsing shell quoting, which is not worth it.
- The allowed set is derived state. New content is invisible until the cache
  refreshes, which fails safe.

## Uninstall

```bash
bash uninstall.sh
```

Restores whatever `logseq` resolved to before this package existed (or removes
the shim outright if nothing was backed up), offers to remove the PreToolUse
guard hook and the config/cache files, and reports what it deliberately left
alone (the Windows PATH entry — harmless once the shim is gone, since PATH just
resolves past it). Confirmed step by step, same as `install.sh`.

The exact command is also stamped into both installed entry points — `cat
~/bin/logseq` if you've forgotten where this repo lives.

## Tests

```
npm test
```

Offline — no graph required. The set model is a pure function of raw graph
facts (`closure()` in `src/scope.js`), so every rule about what is visible is
pinned against a hand-written fixture rather than against the live graph.

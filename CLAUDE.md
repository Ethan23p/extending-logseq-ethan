# Logseq-Tooling

Workspace for building Logseq extensions against the local DB graph.

## Graph

As of 2026-08-19, `logseq graph list` showed `Logseq-DB-Aurelius` as the
default target. Names drift (an older default, `Logseq-DB-Desktop-Epictetus`,
no longer exists) — re-run `logseq graph list` and confirm before acting on a
graph name.

## Hard-won facts

Each entry: the claim, then a cheap way to check it's still true rather than
taking it on faith.

1. **`logseq upsert block --update-properties` silently drops the ref if a
   node-type property shares the call with any other property.** The value
   still gets stored, and `logseq show` renders the write as completely
   correct — only a `:block/refs` query reveals that the link never formed.
   *Verify:* on a scratch graph, write a node property alone vs. bundled with
   another property in one call, then run
   `logseq --graph scratch query --query "[:find ?b :where [?b :block/refs <target-id>]]"`
   for each. If the bundled write comes back empty, the bug is still live —
   set node properties one per call.

2. **`--help` documents claims, not behavior.** `upsert property --help`
   lists only `default|number|date|checkbox|url` for `--type`, but
   `--type node` works anyway and creates a genuine node-typed property with
   real `:block/refs`.
   *Verify:* don't treat an option's absence from `--help` as proof it's
   unsupported. Try it against a scratch graph (`logseq graph create --graph
   scratch`, free and disposable) before believing a limitation.

3. **A nested Agent SDK call made from inside a host Claude Code session can
   silently authenticate as the host instead of failing loudly.** The host
   exports `ANTHROPIC_BASE_URL` and `CLAUDE_CODE_*`/`CLAUDE_AGENT_*` vars that
   a spawned child inherits; unscrubbed, the child just exits 1 with no
   diagnostic.
   *Verify:* if a spawned SDK child exits 1 with no output, `console.log`
   the relevant env vars before assuming a code bug — and debug by printing
   the whole SDK message stream, not just the exit code, since that's where
   this failure actually showed up last time.

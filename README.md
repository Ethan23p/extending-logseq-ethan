# Logseq-Tooling

Building Logseq extensions against the local DB graph.

## `/link` — pretty links, one prompt

Give it a URL. It reads the page, works out the title, who is featured, and
roughly when it was published, then writes a block to today's journal:

```
[Meditations on Moloch](https://slatestarcodex.com/2014/07/30/meditations-on-moloch/)
  Source:    https://slatestarcodex.com/2014/07/30/meditations-on-moloch/
  People:    Scott Alexander
  Published: Jul 30th, 2014
```

`Published` references that day's journal page, so the link surfaces in the
linked references for its publication date.

### Setup

1. Mint a token for the Agent SDK and put it in `.env`:

```bash
claude setup-token
```

```
CLAUDE_CODE_OAUTH_TOKEN=...
```

2. Install dependencies:

```bash
npm install
```

That's it. On first run the tool creates the `People` (node), `Published`
(date), and `Source` (url) properties itself if they don't exist yet.

### Use

```bash
node src/link.mjs "https://example.com/article"
```

Or from Claude Code in this directory:

```
/link https://example.com/article
```

Flags: `--dry-run` to inspect without writing, `--page "<name>"` to target a
page other than today's journal, `--graph "<name>"` to target another graph.

## Verifying the assumptions

The DB-graph behaviours this tool relies on are undocumented, so they are
re-provable rather than asserted:

```bash
npm run verify:facts
```

Builds a scratch graph, checks seven facts, deletes it. Run it if something starts
behaving oddly after a Logseq update.

## Status

- **Phase 1 (done)** — enrichment + CLI write path, driven from the terminal or
  the `/link` skill.
- **Phase 2 (next)** — a Logseq plugin registering `/link` in the editor itself,
  talking to a local sidecar that wraps `src/enrich.mjs`.

See `CLAUDE.md` for the DB-graph facts this is built on.

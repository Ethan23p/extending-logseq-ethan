---
name: link
description: Place a pretty link in Logseq from a URL. Fetches the page, extracts title, people featured, and publication date, then writes a block with those as DB properties.
argument-hint: <url> [--page <page>] [--dry-run]
disable-model-invocation: true
allowed-tools: Bash
---

# /link

Turn a bare URL into a pretty Logseq block.

## Run it

The only required input is the URL. Everything else is inferred.

```bash
node src/link.mjs "<url>"
```

Run from the repo root. Pass the user's URL through unchanged.

Useful flags:

- `--dry-run` — print the extracted metadata as JSON without writing to the graph
- `--page "<name>"` — target a specific page (default: today's journal)
- `--graph "<name>"` — target a specific graph (default: `Logseq-DB-Aurelius`, or `$LOGSEQ_GRAPH`)

## What it produces

A block on today's journal:

```
[Meditations on Moloch](https://slatestarcodex.com/2014/07/30/meditations-on-moloch/)
  Source:    https://slatestarcodex.com/2014/07/30/meditations-on-moloch/
  People:    Scott Alexander
  Published: Jul 30th, 2014
```

`Published` is a reference to that day's journal page, so the link also appears
in the linked references for the date it was published.

## Reporting back

Show the user the block content and the properties that were set. If the tool
prints a `note:` line, pass it along — it means something is degraded but the
write still succeeded.

If extraction looks wrong (missing people, wrong date), re-run with `--dry-run`
to inspect before writing again. Do not hand-edit metadata into the command;
fix the prompt in `src/enrich.mjs` instead so the improvement is permanent.

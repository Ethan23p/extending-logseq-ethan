# Captured write payloads

`outliner-ops.json` holds one real `thread-api/apply-outliner-ops` call per
distinct op, captured from the CLI on 2026-08-27 against a scratch graph. Each
entry carries the `command` that produced it, the raw `argsTransit` string as it
arrived on the wire, and a `decoded` form for reading.

These exist because the write gate's op table was assembled by watching a few
writes and generalising, which is how it came to check `move-blocks`'s
destination and not its sources. Assertions should run against the raw transit,
not the decoded copy — decoding is part of what needs testing.

## Recapturing

The graph is disposable and the capture is a transparent proxy, so this is cheap
to redo when Logseq changes:

```bash
logseq graph create --graph lga-fixtures && logseq server start --graph lga-fixtures
```

Take the port from `logseq server list`, then in one terminal:

```bash
node tools/capture-ops.js --upstream http://127.0.0.1:PORT --out captured.jsonl
```

and in another, with `LOGSEQ_CLI_BASE_URL=http://127.0.0.1:45190` exported, run
each `command` from the fixture file against `--graph lga-fixtures`. Ids in those
commands are from the original run; take fresh ones from the output as you go.

Tear down with `logseq server stop --graph lga-fixtures` and
`logseq graph remove --graph lga-fixtures`.

## What the capture established

Eight ops arise from ordinary CLI use — `create-page`, `insert-blocks`,
`save-block`, `move-blocks`, `batch-set-property`, `batch-remove-property`,
`delete-blocks`, `delete-page`. The v0.1 gate names four of them. Three
consequences worth knowing before reading the payloads:

- **Target positions are not uniform.** `save-block` carries a map, not a uuid;
  `delete-page` carries a bare uuid where every other op carries a list.
- **Tagging is a property write.** `--update-tags` compiles to
  `batch-set-property` on `:block/tags` with the tag's *entity id* as the value.
- **Nested blocks are flattened.** `--blocks-file` with `:block/children`
  produces one `insert-blocks` per node, each targeting the uuid minted by the
  previous call, rather than one nested op.

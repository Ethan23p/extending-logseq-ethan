#!/usr/bin/env node
// Re-prove every claim in CLAUDE.md's "facts about the DB graph" section.
//
//   npm run verify:facts
//
// Runs against a disposable graph and removes it afterwards. Nothing here
// touches a real graph. A FAIL means the CLI changed and the matching numbered
// fact in CLAUDE.md is now wrong -- fix the doc, not the test.
//
// This script exists because reading `--help` was not enough: it omits `node`
// from the property types it accepts, and an earlier version of CLAUDE.md
// recorded that omission as a hard limitation. It was not.

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { resolveLogseq } from '../src/cli-bin.mjs'

const run = promisify(execFile)
const GRAPH = 'facts-verify-scratch'
const bin = resolveLogseq()

const spawn = (args) =>
  run(bin.command, [...bin.prefix, ...args], {
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, ...bin.env },
  })

// Returns the CLI's output even when it exits non-zero. Failure text lands on
// stdout for some commands and stderr for others, so both are returned.
async function ls(...args) {
  try {
    const { stdout } = await spawn(['--graph', GRAPH, ...args])
    return stdout
  } catch (e) {
    const combined = (e.stdout ?? '') + (e.stderr ?? '')
    if (combined.trim()) return combined
    throw e
  }
}

const results = []
async function check(fact, fn) {
  try {
    results.push({ fact, ok: true, detail: await fn() })
  } catch (e) {
    results.push({ fact, ok: false, detail: e.message })
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}

const firstId = (out) => {
  const m = out.match(/^\s*(\d+)\s*$/m)
  return m ? Number(m[1]) : null
}

const rowFor = (table, name) =>
  table.split('\n').find((line) => new RegExp('\\s' + name + '\\s').test(line))

const identIn = (row) => (row ? row.match(/user\.property\/\S+/)?.[0] : null)

async function main() {
  await spawn(['graph', 'create', '--graph', GRAPH])

  await check('1. user property idents carry a random suffix', async () => {
    await ls('upsert', 'property', '--name', 'Verify', '--type', 'default', '--cardinality', 'many')
    const ident = identIn(rowFor(await ls('list', 'property'), 'Verify'))
    assert(ident, 'no user.property ident found for Verify')
    assert(ident !== 'user.property/Verify', 'ident had no random suffix: ' + ident)
    return ident
  })

  await check('2. [[Name]] in a default property is literal text, not a ref', async () => {
    await ls('upsert', 'page', '--page', 'VerifyPage')
    const ident = identIn(rowFor(await ls('list', 'property'), 'Verify'))
    const pid = firstId(await ls('upsert', 'page', '--page', 'Verify Person'))
    const bid = firstId(await ls('upsert', 'block', '--target-page', 'VerifyPage', '--content', 'ref test'))
    await ls('upsert', 'block', '--id', String(bid), '--update-properties', '{:' + ident + ' ["[[Verify Person]]"]}')
    const refs = await ls('query', '--query', '[:find ?b :where [?b :block/refs ' + pid + ']]')
    assert(refs.trim() === '', 'expected no refs, got: ' + refs.trim().slice(0, 80))
    return 'no :block/refs created, as expected'
  })

  await check('3. --type node works despite being absent from --help', async () => {
    const help = await ls('upsert', 'property', '--help')
    const advertised = /--type[^\n]*\bnode\b/.test(help)
    await ls('upsert', 'property', '--name', 'Nodey', '--type', 'node', '--cardinality', 'many')
    const row = rowFor(await ls('list', 'property'), 'Nodey')
    assert(row, 'Nodey was not created')
    assert(/\bnode\b/.test(row), 'created but not node-typed: ' + row.trim().slice(0, 100))
    return advertised
      ? 'created; --help now advertises node as well'
      : 'created, though --help still omits node from its listed choices'
  })

  await check('4. a node property value is a page db/id, and makes a real ref', async () => {
    const ident = identIn(rowFor(await ls('list', 'property'), 'Nodey'))
    const pid = firstId(await ls('upsert', 'page', '--page', 'Verify Node Target'))
    const bid = firstId(await ls('upsert', 'block', '--target-page', 'VerifyPage', '--content', 'node test'))
    await ls('upsert', 'block', '--id', String(bid), '--update-properties', '{:' + ident + ' [' + pid + ']}')
    const title = await ls('query', '--query',
      '[:find ?t :where [' + bid + ' :' + ident + ' ?v] [?v :block/title ?t]]')
    assert(title.includes('Verify Node Target'), 'value did not resolve: ' + title.slice(0, 120))
    const refs = await ls('query', '--query', '[:find ?b :where [?b :block/refs ' + pid + ']]')
    assert(refs.includes(String(bid)), 'expected a :block/refs entry, got: ' + refs.trim().slice(0, 80))
    return 'id resolved to the page and created :block/refs'
  })

  await check('5. date properties require a journal page id', async () => {
    await ls('upsert', 'property', '--name', 'When', '--type', 'date', '--cardinality', 'one')
    const ident = identIn(rowFor(await ls('list', 'property'), 'When'))

    const bad = await ls('upsert', 'block', '--target-page', 'VerifyPage',
      '--content', 'bad date', '--update-properties', '{:' + ident + ' "2026-03-14"}')
    assert(/journal date/i.test(bad), 'expected a journal-date failure, got: ' + bad.slice(0, 120))

    const jid = firstId(await ls('upsert', 'page', '--page', 'Mar 14th, 2026'))
    const day = await ls('query', '--query', '[:find ?d :where [' + jid + ' :block/journal-day ?d]]')
    assert(day.includes('20260314'), 'journal-day not set: ' + day.slice(0, 80))

    const good = await ls('upsert', 'block', '--target-page', 'VerifyPage',
      '--content', 'good date', '--update-properties', '{:' + ident + ' ' + jid + '}')
    assert(!/Failure|Error \(/.test(good), 'journal id rejected: ' + good.slice(0, 120))
    return 'plain title "Mar 14th, 2026" became journal page ' + jid + ' (day 20260314)'
  })

  // This is the subtlest fact here, and the most costly to get wrong: the value
  // is stored either way, so a broken write looks completely correct in `show`.
  // Only the missing :block/refs reveals it.
  await check('7. a node property must be the ONLY key in its update call', async () => {
    const nodeIdent = identIn(rowFor(await ls('list', 'property'), 'Nodey'))
    const urlIdent = identIn(rowFor(await ls('list', 'property'), 'Verify'))

    // Alone -> refs are populated.
    const solo = firstId(await ls('upsert', 'page', '--page', 'Refs Solo'))
    const bSolo = firstId(await ls('upsert', 'block', '--target-page', 'VerifyPage', '--content', 'solo prop'))
    await ls('upsert', 'block', '--id', String(bSolo), '--update-properties', '{:' + nodeIdent + ' [' + solo + ']}')
    const soloRefs = await ls('query', '--query', '[:find ?b :where [?b :block/refs ' + solo + ']]')
    assert(soloRefs.includes(String(bSolo)),
      'a lone node property failed to populate :block/refs: ' + soloRefs.trim().slice(0, 80))

    // Alongside another property -> value stored, but refs silently skipped.
    const mixed = firstId(await ls('upsert', 'page', '--page', 'Refs Mixed'))
    const bMixed = firstId(await ls('upsert', 'block', '--target-page', 'VerifyPage', '--content', 'mixed props'))
    await ls('upsert', 'block', '--id', String(bMixed), '--update-properties',
      '{:' + urlIdent + ' ["x"] :' + nodeIdent + ' [' + mixed + ']}')
    const storedTitle = await ls('query', '--query',
      '[:find ?t :where [' + bMixed + ' :' + nodeIdent + ' ?v] [?v :block/title ?t]]')
    assert(storedTitle.includes('Refs Mixed'), 'mixed write did not even store the value')
    const mixedRefs = await ls('query', '--query', '[:find ?b :where [?b :block/refs ' + mixed + ']]')

    return mixedRefs.includes(String(bMixed))
      ? 'NOTE: mixed writes now populate refs too -- the one-property-per-call ' +
        'split in graph.mjs createBlock may no longer be necessary.'
      : 'confirmed: mixed write stores the value but skips :block/refs. ' +
        'Write one property per call.'
  })

  await check('6. failure text may be on stdout OR stderr; parse both', async () => {
    let exitCode = 0
    let where = 'stdout'
    const out = await spawn(['--graph', GRAPH, 'upsert', 'block', '--id', '999999999', '--content', 'nope'])
      .then((r) => r.stdout)
      .catch((e) => {
        exitCode = e.code ?? 1
        const onStdout = /Failure|Error \(/.test(e.stdout ?? '')
        where = onStdout ? 'stdout' : 'stderr'
        return (e.stdout ?? '') + (e.stderr ?? '')
      })
    assert(/Failure|Error \(/.test(out), 'expected Failure/Error somewhere, got: ' + out.slice(0, 120))
    return 'message on ' + where + '; exit code ' + exitCode + '. Always read both streams.'
  })
}

main()
  .catch((e) => results.push({ fact: 'harness', ok: false, detail: e.message }))
  .finally(async () => {
    await spawn(['graph', 'remove', '--graph', GRAPH]).catch(() => {})

    let failed = 0
    for (const r of results) {
      if (!r.ok) failed++
      console.log((r.ok ? 'PASS' : 'FAIL') + '  ' + r.fact + '\n        ' + r.detail)
    }
    console.log(failed ? '\n' + failed + ' check(s) failed -- update CLAUDE.md.' : '\nAll facts still hold.')
    process.exit(failed ? 1 : 0)
  })

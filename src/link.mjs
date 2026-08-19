#!/usr/bin/env node
// /link -- turn a bare URL into a pretty, queryable Logseq block.
//
//   node src/link.mjs <url> [--graph <name>] [--page <name>] [--dry-run]

import { enrich } from './enrich.mjs'
import {
  propertyIdent, ensurePage, ensureJournalPage, createBlock, logseq, assertOk,
} from './graph.mjs'

const DEFAULT_GRAPH = process.env.LOGSEQ_GRAPH ?? 'Logseq-DB-Aurelius'

// name -> the schema this tool needs. `--type node` is accepted even though
// `upsert property --help` omits it; verify-facts.mjs check 3 proves it.
const SCHEMA = {
  Source: { type: 'url', cardinality: 'one' },
  Published: { type: 'date', cardinality: 'one' },
  People: { type: 'node', cardinality: 'many' },
}

async function main(argv) {
  const args = parseArgs(argv)
  if (!args.url) {
    console.error('usage: link <url> [--graph <name>] [--page <name>] [--dry-run]')
    process.exit(2)
  }

  const opts = { graph: args.graph }

  process.stderr.write(`Reading ${args.url} ...\n`)
  const meta = await enrich(args.url)

  const page = args.page ?? todayJournalTitle()
  const content = `[${meta.title}](${meta.url})`

  if (args.dryRun) {
    console.log(JSON.stringify({ ...meta, page, content }, null, 2))
    return
  }

  const props = {}

  const source = await ensureProperty('Source', opts)
  props[`:${source.ident}`] = meta.url

  if (meta.published) {
    const published = await ensureProperty('Published', opts)
    props[`:${published.ident}`] = await ensureJournalPage(meta.published, opts)
  }

  if (meta.people.length) {
    const people = await ensureProperty('People', opts)
    if (people.type === 'node') {
      const ids = []
      for (const name of meta.people) ids.push(await ensurePage(name, opts))
      props[`:${people.ident}`] = ids
    } else {
      // Degraded: a default-type property stores "[[Name]]" as literal text,
      // so these read correctly but do not link. See README for the upgrade.
      props[`:${people.ident}`] = meta.people.map((n) => `[[${n}]]`)
      warnOnce(
        `"People" is a ${people.type} property, so names are stored as text, not links.\n` +
        `  To link them: in Logseq, open the People property and set its type to "Node".`,
      )
    }
  }

  await ensurePage(page, opts)
  const id = await createBlock({ page, content, properties: props }, opts)

  console.log(content)
  if (meta.people.length) console.log(`  People:    ${meta.people.join(', ')}`)
  if (meta.published) console.log(`  Published: ${meta.published}`)
  console.log(`  -> ${page}${id ? ` (block ${id})` : ''}`)
}

/**
 * Return the property, creating it if absent.
 * `--type node` works even though `upsert property --help` omits it from its
 * list of choices; scripts/verify-facts.mjs proves this against a scratch graph.
 */
async function ensureProperty(name, opts) {
  const found = await propertyIdent(name, opts)
  if (found) return found

  const want = SCHEMA[name]
  assertOk(
    await logseq(
      ['upsert', 'property', '--name', name, '--type', want.type,
       '--cardinality', want.cardinality],
      opts,
    ),
    `create property "${name}"`,
  )

  const created = await propertyIdent(name, opts)
  if (!created) throw new Error(`created property "${name}" but could not resolve its ident`)
  return created
}

let warned = new Set()
function warnOnce(msg) {
  if (warned.has(msg)) return
  warned.add(msg)
  process.stderr.write(`note: ${msg}\n`)
}

function todayJournalTitle() {
  const d = new Date()
  const iso = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return journalTitleOf(iso)
}

const pad = (n) => String(n).padStart(2, '0')

function journalTitleOf(iso) {
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const [y, m, d] = iso.split('-').map(Number)
  const suffix = d > 3 && d < 21 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[d % 10] ?? 'th')
  return `${MONTHS[m - 1]} ${d}${suffix}, ${y}`
}

function parseArgs(argv) {
  const out = { graph: DEFAULT_GRAPH, page: null, dryRun: false, url: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--graph') out.graph = argv[++i]
    else if (a === '--page') out.page = argv[++i]
    else if (a === '--dry-run') out.dryRun = true
    else if (!a.startsWith('-')) out.url ??= a
  }
  return out
}

main(process.argv.slice(2)).catch((e) => {
  console.error(`error: ${e.message}`)
  process.exit(1)
})

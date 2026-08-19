// Thin wrapper over the `logseq` CLI.
//
// Two facts drive the design here, both established empirically against a
// scratch graph (see CLAUDE.md):
//   - User property idents carry a random suffix (user.property/People-jOJMPItJ),
//     so they must be resolved by display name at runtime, never hardcoded.
//   - Node-type property values are page db/ids. `[[Name]]` inside a property
//     value is stored as literal text and creates no reference.

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { resolveLogseq } from './cli-bin.mjs'

const run = promisify(execFile)

async function logseq(args, { graph }) {
  const bin = resolveLogseq()
  try {
    const { stdout } = await run(
      bin.command,
      [...bin.prefix, '--graph', graph, ...args],
      {
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, ...bin.env },
      },
    )
    return stdout
  } catch (e) {
    // The CLI exits non-zero on validation failures, and the useful text lands
    // on stdout for some commands and stderr for others. Return whichever
    // carries it so assertOk can raise the real message instead of a wall of
    // argv. scripts/verify-facts.mjs check 6 pins this behaviour.
    const combined = (e.stdout ?? '') + (e.stderr ?? '')
    if (/Failure|Error \(/.test(combined)) return combined
    throw e
  }
}

// The CLI reports failures on stdout with exit code 0, so check the text.
function assertOk(out, what) {
  const failure = out.match(/^(Failure|Error)\s*\((.+?)\)(.*)$/m)
  if (failure) throw new Error(`${what}: ${failure[2]}${failure[3] ?? ''}`)
  return out
}

/** Resolve a property's ident from its display name. */
export async function propertyIdent(name, opts) {
  const out = await logseq(['list', 'property'], opts)
  for (const line of out.split('\n')) {
    // id  title  ident  type  cardinality  ...
    const m = line.match(/^\s*(\d+)\s+(.+?)\s{2,}(\S+\/\S+)\s+(\S+)\s+(\S+)/)
    if (m && m[2].trim() === name) {
      return { id: +m[1], ident: m[3], type: m[4], cardinality: m[5] }
    }
  }
  return null
}

/** db/id of a page by exact title, or null. */
export async function findPage(title, opts) {
  const q = `[:find ?e :where [?e :block/title ${JSON.stringify(title)}] [?e :block/name]]`
  const out = await logseq(['query', '--query', q], opts)
  const m = out.match(/\[(\d+)\]/)
  return m ? +m[1] : null
}

/** db/id of a page by title, creating it if absent. */
export async function ensurePage(title, opts) {
  const existing = await findPage(title, opts)
  if (existing) return existing
  const out = assertOk(
    await logseq(['upsert', 'page', '--page', title], opts),
    `create page "${title}"`,
  )
  const m = out.match(/^\s*(\d+)\s*$/m)
  if (!m) throw new Error(`could not read new page id for "${title}"`)
  return +m[1]
}

/**
 * db/id of the journal page for an ISO date (YYYY-MM-DD).
 * Creating a page titled "Mar 14th, 2026" makes a real journal page whose
 * :block/journal-day is 20260314 -- that is what a date property points at.
 */
export async function ensureJournalPage(iso, opts) {
  const day = +iso.replaceAll('-', '')
  const q = `[:find ?e :where [?e :block/journal-day ${day}]]`
  const found = (await logseq(['query', '--query', q], opts)).match(/\[(\d+)\]/)
  if (found) return +found[1]
  return ensurePage(journalTitle(iso), opts)
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function journalTitle(iso) {
  const [y, m, d] = iso.split('-').map(Number)
  return `${MONTHS[m - 1]} ${d}${ordinal(d)}, ${y}`
}

function ordinal(d) {
  if (d > 3 && d < 21) return 'th'
  return { 1: 'st', 2: 'nd', 3: 'rd' }[d % 10] ?? 'th'
}

/**
 * Create a block, then apply each property in its own call.
 *
 * Both steps are deliberate, and each is pinned by scripts/verify-facts.mjs:
 *
 *   - Properties must be set on an EXISTING block. Passing --update-properties
 *     on the creating call stores the value but can leave :block/refs empty.
 *   - Each property needs its OWN call. Putting a node property in the same
 *     --update-properties map as any other property stores the value correctly
 *     but silently skips :block/refs, so the block never shows up in the
 *     referenced page's linked references.
 *
 * `properties` is a plain object of ident -> value; values are encoded here.
 */
export async function createBlock({ page, content, properties = {} }, opts) {
  const out = assertOk(
    await logseq(['upsert', 'block', '--target-page', page, '--content', content], opts),
    'create block',
  )
  const id = out.match(/^\s*(\d+)\s*$/m)?.[1] ?? null
  if (!id) return null

  for (const [ident, value] of Object.entries(properties)) {
    assertOk(
      await logseq(
        ['upsert', 'block', '--id', String(id), '--update-properties', edn({ [ident]: value })],
        opts,
      ),
      `set property ${ident}`,
    )
  }
  return +id
}

export function edn(map) {
  const parts = Object.entries(map).map(([k, v]) => `${k} ${ednValue(v)}`)
  return `{${parts.join(' ')}}`
}

function ednValue(v) {
  if (Array.isArray(v)) return `[${v.map(ednValue).join(' ')}]`
  if (typeof v === 'number') return String(v)
  return JSON.stringify(v)
}

export { logseq, assertOk }

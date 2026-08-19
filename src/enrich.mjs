// Turn a bare URL into link metadata, using the Claude Agent SDK.
//
// Authentication rides on CLAUDE_CODE_OAUTH_TOKEN (see auth.mjs), so this works
// from any terminal without an API key.
//
// Note on prompt placement: the SDK passes `systemPrompt` to the spawned child
// as a command-line argument, but streams `prompt` over stdin. A large,
// quote-heavy instruction block on argv fails on Windows, so the whole spec
// lives in the prompt instead. Keep it that way.

import { prepareAuth } from './auth.mjs'

// The SDK is imported dynamically, AFTER prepareAuth() has cleaned the
// environment. A static import is hoisted and evaluated before any module body
// runs, so the SDK would capture the host session's auth wiring and the spawned
// child would exit 1 with no diagnostics.

function buildPrompt(url) {
  return `Extract citation metadata for this URL: ${url}

Return ONE JSON object and nothing else, with exactly these keys:

title      - the work's own title, with site/section suffixes stripped
url        - the canonical URL, with tracking parameters removed
people     - an array of humans featured in the work
published  - the publication date as YYYY-MM-DD, or null

For people: include ONLY those credited for making or appearing in the work --
its authors, hosts, guests, interviewees, and speakers. These are the names you
would put in a citation.

Do NOT include people merely mentioned, quoted, cited, or discussed inside the
content. An essay that argues with ten thinkers still has one author.

Use each person's normally credited full name. Exclude organisations,
publications, and generic bylines such as Staff Writer. Use an empty array if
there are genuinely none. Never invent a name.

For published: use the work's publication date, not today's date and not a last
updated date. Approximate is fine. If only a month is known, use the 1st of it.
If only a year is known, use January 1st. Use null only when there is no date
signal at all.

Start by fetching the URL. If the fetch is blocked or returns no useful content
-- common for YouTube, X, and paywalled sites -- do NOT retry the fetch. Run one
web search for the URL or its video id instead, and take the metadata from the
results.

If you still cannot identify the work after that, return the object anyway:
infer a title from the URL, use an empty people array, and null for published.
Returning a partial object is always better than returning nothing.

Output raw JSON with no prose and no markdown fences.`
}

export async function enrich(url, { model = 'claude-sonnet-5' } = {}) {
  prepareAuth()
  url = canonicalise(url)
  const { query } = await import('@anthropic-ai/claude-agent-sdk')

  let text = ''
  for await (const message of query({
    prompt: buildPrompt(url),
    options: {
      model,
      allowedTools: ['WebFetch', 'WebSearch'],
      permissionMode: 'bypassPermissions',
      maxTurns: 10,
      // Keep the extraction agent hermetic: no CLAUDE.md, no project settings.
      settingSources: [],
    },
  })) {
    if (message.type === 'result' && message.subtype === 'success') {
      text = message.result ?? ''
    }
  }

  return normalise(parseJson(text), url)
}

/**
 * Drop tracking parameters and normalise share links. youtu.be/<id> is far
 * harder for a model to identify than the canonical watch URL.
 */
export function canonicalise(input) {
  let u
  try {
    u = new URL(input)
  } catch {
    return input
  }

  if (u.hostname === 'youtu.be') {
    const id = u.pathname.replace(/^\//, '')
    if (id) return `https://www.youtube.com/watch?v=${id}`
  }

  const JUNK = /^(si|utm_[a-z]+|fbclid|gclid|ref|ref_src|s|t|feature)$/i
  for (const key of [...u.searchParams.keys()]) {
    if (JUNK.test(key)) u.searchParams.delete(key)
  }
  return u.toString().replace(/\?$/, '')
}

function parseJson(text) {
  const cleaned = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '')
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start === -1 || end === -1) {
    throw new Error(`Could not parse metadata from model output:\n${text.slice(0, 400)}`)
  }
  return JSON.parse(cleaned.slice(start, end + 1))
}

function normalise(raw, fallbackUrl) {
  const people = Array.isArray(raw.people)
    ? [...new Set(raw.people.map((p) => String(p).trim()).filter(Boolean))]
    : []

  const published =
    typeof raw.published === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.published.trim())
      ? raw.published.trim()
      : null

  return {
    title: String(raw.title ?? '').trim() || fallbackUrl,
    url: String(raw.url ?? '').trim() || fallbackUrl,
    people,
    published,
  }
}

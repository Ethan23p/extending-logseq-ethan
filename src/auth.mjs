// Prepare the environment for a nested Agent SDK call.
//
// `query()` spawns a Claude Code subprocess that inherits process.env, and the
// SDK exposes no env option -- so the environment is sanitised here, in-process,
// before the first query.
//
// Two problems this solves:
//   1. A .env holding CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`) needs
//      loading; the SDK does not read .env itself.
//   2. When this tool runs *inside* a Claude Code session -- which is exactly
//      what the /link skill does -- the session exports ANTHROPIC_BASE_URL and a
//      set of CLAUDE_CODE_* vars wiring the child to the host's auth proxy. A
//      nested SDK spawn inherits them and authenticates as the host session
//      instead of using our token.

import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

// Inherited from a host Claude Code session; must not reach the child.
const KEEP = new Set(['CLAUDE_CODE_OAUTH_TOKEN'])
const SCRUB_EXACT = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDECODE']
const SCRUB_PREFIX = ['CLAUDE_CODE_', 'CLAUDE_AGENT_', 'CLAUDE_PREVIEW_']

export function prepareAuth() {
  for (const key of Object.keys(process.env)) {
    if (KEEP.has(key)) continue
    const hit =
      SCRUB_EXACT.includes(key) ||
      SCRUB_PREFIX.some((p) => key.startsWith(p)) ||
      key === 'CLAUDE_PID' ||
      key === 'CLAUDE_EFFORT'
    if (hit) delete process.env[key]
  }

  const envFile = join(ROOT, '.env')
  if (existsSync(envFile)) {
    // Node >=20.12. Values are never logged.
    process.loadEnvFile(envFile)
  }

  if (!process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_API_KEY) {
    throw new Error(
      'No Agent SDK credential found.\n' +
      '  Run `claude setup-token` and put the result in .env as:\n' +
      '    CLAUDE_CODE_OAUTH_TOKEN=...',
    )
  }
}

// Resolve how to invoke the `logseq` CLI as a spawnable argv.
//
// On Windows the `logseq` on PATH is a .cmd shim that runs the Electron binary
// in node mode. execFile cannot spawn a .cmd, and going through a shell would
// mangle the EDN arguments (they contain quotes and braces), so the shim is
// parsed to recover the real executable.

import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'

let cached = null

export function resolveLogseq() {
  if (cached) return cached

  const override = process.env.LOGSEQ_BIN
  if (override) return (cached = { command: override, prefix: [], env: {} })

  if (process.platform !== 'win32') {
    return (cached = { command: 'logseq', prefix: [], env: {} })
  }

  const shim = whereCmd('logseq.cmd') ?? whereCmd('logseq')
  if (shim && shim.endsWith('.cmd') && existsSync(shim)) {
    const text = readFileSync(shim, 'utf8')
    // "C:\...\Logseq.exe" "C:\...\logseq-cli.js" %*
    const m = text.match(/"([^"]+\.exe)"\s+"([^"]+\.js)"/i)
    if (m) {
      return (cached = {
        command: m[1],
        prefix: [m[2]],
        env: { ELECTRON_RUN_AS_NODE: '1' },
      })
    }
  }

  throw new Error(
    'Could not locate the logseq CLI. Install it, or set LOGSEQ_BIN to the executable.',
  )
}

function whereCmd(name) {
  try {
    return execFileSync('where', [name], { encoding: 'utf8', windowsHide: true })
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean) ?? null
  } catch {
    return null
  }
}

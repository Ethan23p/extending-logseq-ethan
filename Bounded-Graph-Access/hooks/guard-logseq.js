#!/usr/bin/env node
'use strict';

// PreToolUse guard.
//
// The shim bounds what comes back, but it only sees calls that resolve
// `logseq` by name. A command naming the real binary directly goes around it.
// Blocking is the one thing a hook can reliably do — PostToolUse cannot
// modify or replace tool output, so there is no filtering position at the
// harness boundary — and this is that block.

const BYPASS = [
  { re: /Logseq\.exe/i, what: 'the Logseq executable directly' },
  { re: /logseq-cli\.js/i, what: 'the CLI entry script directly' },
  { re: /WindowsApps[\\/]+logseq\.cmd/i, what: 'the real logseq.cmd directly' },
  { re: /LOGSEQ_CLI_BASE_URL/i, what: "the db-worker's HTTP port directly" },
  // The Electron API server. Anchored to a loopback host so that prose merely
  // naming the port — this package's own docs discuss it — does not match.
  { re: /(?:127\.0\.0\.1|localhost|\[::1\])\s*:\s*12315/i, what: 'the Electron API server on 12315' },
];

// Both shell tools can name the real binary, so both are guarded. Heredoc
// stripping below is bash syntax; a PowerShell here-string is left in place,
// which errs toward a false positive, never a hole.
const TOOLS = ['Bash', 'PowerShell'];

// Harness-side prefilter, one hook handler per pattern, so node is spawned
// only for commands that could reach Logseq instead of on every shell call. A
// hook's `if` takes exactly one permission rule, hence a list. `*ogseq*`
// catches Logseq.exe, logseq-cli.js, logseq.cmd and plain `logseq` whatever
// the case of the first letter; `*OGSEQ*` catches LOGSEQ_CLI_BASE_URL. The
// docs call `if` best-effort — where it cannot tell what a command is, it runs
// the hook anyway — so it narrows the trigger and BYPASS above stays the
// authority. test/guard.test.js checks every BYPASS pattern is covered.
const IF_PATTERNS = ['*ogseq*', '*OGSEQ*', '*12315*'];

// The settings.json PreToolUse entries: one per tool, one handler per pattern.
function hookEntries(command) {
  return TOOLS.map((tool) => ({
    matcher: tool,
    hooks: IF_PATTERNS.map((p) => ({ type: 'command', command, if: `${tool}(${p})` })),
  }));
}

// A heredoc body is data, not a command: `cat > notes.md <<'EOF'` writing a
// paragraph about Logseq.exe is prose, and blocking it stops this package's
// own documentation from being edited through a shell. Bodies are stripped
// before matching.
//
// The exception is a heredoc fed to an interpreter — `bash <<'EOF'` executes
// its body — so those are kept. Where the shape is at all ambiguous the body
// is kept too: a missed strip is a false positive, an over-eager one is a
// hole.
const HEREDOC = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/;
const INTERPRETER = /(?:^|[\s|;&(])(?:bash|sh|zsh|ksh|dash|node|python3?|perl|ruby|eval)(?:\s|$)/;

function stripHeredocs(command) {
  const lines = command.split('\n');
  const kept = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i++];
    kept.push(line);

    const m = HEREDOC.exec(line);
    // More than one `<<` on a line is a shape this does not model. Keeping
    // everything is the safe reading.
    if (!m || (line.match(/<<-?\s*['"]?[A-Za-z_]/g) || []).length > 1) continue;

    const delim = m[2];
    const executed = INTERPRETER.test(line);
    const terminator = new RegExp('^\\s*' + delim + '\\s*$');

    while (i < lines.length && !terminator.test(lines[i])) {
      if (executed) kept.push(lines[i]);
      i++;
    }
    if (i < lines.length) kept.push(lines[i++]); // the delimiter line itself
  }

  return kept.join('\n');
}

function findBypass(command) {
  const scanned = stripHeredocs(command || '');
  return BYPASS.find((b) => b.re.test(scanned)) || null;
}

function main() {
  let raw = '';
  process.stdin.on('data', (c) => (raw += c));
  process.stdin.on('end', () => {
    let input;
    try {
      input = JSON.parse(raw);
    } catch (e) {
      process.exit(0); // not our business; let the normal flow decide
    }

    const command = (input && input.tool_input && input.tool_input.command) || '';
    const hit = findBypass(command);
    if (!hit) process.exit(0);

    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason:
            `This command reaches ${hit.what}, which bypasses the graph boundary. ` +
            `Call \`logseq\` by name instead so the returns are bounded.`,
        },
      })
    );
    process.exit(0);
  });
}

if (require.main === module) main();

module.exports = { findBypass, stripHeredocs, BYPASS, IF_PATTERNS, hookEntries };

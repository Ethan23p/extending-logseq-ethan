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
];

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
  const hit = BYPASS.find((b) => b.re.test(command));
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

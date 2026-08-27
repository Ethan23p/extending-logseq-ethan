'use strict';

// PreToolUse hook: make sure the scoping proxy is up before any `logseq` call.
//
// Claude Code hands this the tool call as JSON on stdin. If the command mentions
// logseq and nothing is listening on the proxy port, spawn one detached and wait
// for the bind. Already-running is a sub-millisecond TCP check. ADR-0005.
//
// This is a health check, not a rewrite. It never modifies the command, so a
// false negative means the call fails loudly and a false positive means one
// wasted port probe — neither direction leaks anything. That is what separates
// it from the `updatedInput` string-splicing ADR-0002 rules out.

const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const config = require('../src/config').load();

const PROXY_ENTRY = path.join(__dirname, '..', 'src', 'proxy.js');
const BIND_TIMEOUT_MS = 15000;

function isListening(port, timeoutMs = 300) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    const done = (result) => { sock.destroy(); resolve(result); };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('error', () => done(false));
    sock.connect(port, '127.0.0.1', () => done(true));
  });
}

async function waitForBind(port, deadline) {
  while (Date.now() < deadline) {
    if (await isListening(port)) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

function spawnProxy() {
  // Detached with stdio ignored, then unref'd: the child outlives this hook.
  // Verified on Windows — the parent exits and the child keeps its port.
  const child = spawn(process.execPath, [PROXY_ENTRY], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, LOGSEQ_CLI_BASE_URL: undefined },
  });
  child.unref();
}

async function main() {
  const raw = await readStdin();

  let command = '';
  try {
    command = JSON.parse(raw).tool_input.command || '';
  } catch (_) {
    return 0; // not a shape we recognise; never block on our own parsing
  }

  if (!/\blogseq\b/.test(command)) return 0;
  if (await isListening(config.port)) return 0;

  spawnProxy();

  // Concurrent Claude sessions race here. Whoever loses the bind exits quietly
  // (EADDRINUSE is handled in proxy.js), so waiting for *a* listener is right.
  const up = await waitForBind(config.port, Date.now() + BIND_TIMEOUT_MS);
  if (!up) {
    process.stderr.write(
      `The Logseq scoping proxy did not start on port ${config.port}. ` +
      `Logseq calls will fail until it does — this is a proxy problem, not a Logseq one. ` +
      `Try: node "${PROXY_ENTRY}"\n`);
    return 2;
  }
  return 0;
}

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => resolve(''));
  });
}

main().then((code) => process.exit(code)).catch((e) => {
  process.stderr.write(`ensure-proxy hook failed: ${e.message}\n`);
  process.exit(2);
});

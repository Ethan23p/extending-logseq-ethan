'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { findBypass, stripHeredocs, IF_PATTERNS, hookEntries } = require('../hooks/guard-logseq');

const denied = (cmd) => findBypass(cmd) !== null;

// --- the harness prefilter must never hide a bypass from the guard ------------

// Approximates the harness's glob: `*` spans anything, the rest is literal.
// Deliberately case-sensitive, the stricter reading, so a pass here cannot
// be leaning on case-folding the harness may not do.
const globs = IF_PATTERNS.map((p) => {
  const src = p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp('^' + src + '$', 's');
});
const prefiltered = (cmd) => globs.some((g) => g.test(cmd));

test('every command the guard denies also passes the if-prefilter', () => {
  const samples = [
    'C:\\Logseq-DB-app\\Logseq.exe --version',
    'c:\\logseq-db-app\\logseq.exe --version',
    'C:\\LOGSEQ-DB-APP\\LOGSEQ.EXE --version',
    'node "C:/Logseq-DB-app/resources/app.asar/js/logseq-cli.js" show',
    'C:\\Users\\Ethan\\AppData\\Local\\Microsoft\\WindowsApps\\logseq.cmd list page',
    'LOGSEQ_CLI_BASE_URL=http://127.0.0.1:55857 logseq show --page x',
    'export LOGSEQ_CLI_BASE_URL=http://127.0.0.1:55857',
    'curl -s http://127.0.0.1:12315/api',
    'curl "http://[::1]:12315/api"',
    '& "C:\\Logseq-DB-app\\Logseq.exe" graph list',
    '$env:LOGSEQ_CLI_BASE_URL = "http://127.0.0.1:55857"',
    'Invoke-RestMethod http://127.0.0.1:12315/api',
  ];
  for (const cmd of samples) {
    if (!denied(cmd)) continue;
    assert.ok(prefiltered(cmd), `prefilter would skip the guard for: ${cmd}`);
  }
});

test('the prefilter skips commands with nothing to do with Logseq', () => {
  assert.ok(!prefiltered('git status'));
  assert.ok(!prefiltered('npm test'));
});

test('both shell tools get the same prefiltered handlers', () => {
  const entries = hookEntries('node guard');
  assert.deepStrictEqual(entries.map((e) => e.matcher), ['Bash', 'PowerShell']);
  for (const e of entries) {
    assert.deepStrictEqual(e.hooks.map((h) => h.if), IF_PATTERNS.map((p) => `${e.matcher}(${p})`));
  }
});

// --- the bypasses that must always be caught ---------------------------------

test('denies the real binary by path', () => {
  assert.ok(denied('C:\\Logseq-DB-app\\Logseq.exe --version'));
  assert.ok(denied('node "C:/Logseq-DB-app/resources/app.asar/js/logseq-cli.js" show'));
  assert.ok(denied('C:\\Users\\Ethan\\AppData\\Local\\Microsoft\\WindowsApps\\logseq.cmd list page'));
});

test('denies the db-worker base url', () => {
  assert.ok(denied('LOGSEQ_CLI_BASE_URL=http://127.0.0.1:55857 logseq show --page x'));
});

test('denies the Electron API server on a loopback host', () => {
  assert.ok(denied('curl -s http://127.0.0.1:12315/api'));
  assert.ok(denied('curl http://localhost:12315/mcp'));
  assert.ok(denied('curl "http://[::1]:12315/api"'));
});

test('the bare port number is not a bypass on its own', () => {
  // This package's own docs discuss the port. Prose naming it must stay
  // editable; only an address aimed at it is a bypass.
  assert.ok(!denied('echo "the Electron API on 12315 is out of scope"'));
  assert.ok(!denied('grep -n 12315 PLAN.md'));
});

test('an ordinary bounded call passes', () => {
  assert.ok(!denied('logseq show --page "Claude\'s Workspace" --level 2'));
  assert.ok(!denied('logseq query --query \'[:find (count ?b) . :where [?b :block/refs ?r]]\''));
});

// --- prose about the bypasses must not be mistaken for them ------------------

test('a heredoc body naming a bypass is prose, not a command', () => {
  const cmd = [
    "cat > HANDOFF.md <<'EOF'",
    'The hook denies Logseq.exe and logseq-cli.js directly.',
    'It also denies http://127.0.0.1:12315/api.',
    'EOF',
  ].join('\n');
  assert.ok(!denied(cmd), 'writing documentation about the guard must not trip the guard');
});

test('an unquoted heredoc delimiter works the same way', () => {
  assert.ok(!denied(['cat > notes.md <<EOF', 'about Logseq.exe', 'EOF'].join('\n')));
});

test('a dash-heredoc body is stripped too', () => {
  assert.ok(!denied(['\tcat > notes.md <<-EOF', '\tabout Logseq.exe', '\tEOF'].join('\n')));
});

test('text after the heredoc closes is still scanned', () => {
  const cmd = [
    "cat > notes.md <<'EOF'",
    'harmless prose',
    'EOF',
    'C:\\Logseq-DB-app\\Logseq.exe show',
  ].join('\n');
  assert.ok(denied(cmd), 'stripping a body must not blind the scan to what follows');
});

// --- the strip must never open a hole ---------------------------------------

test('a heredoc fed to an interpreter is executed, so its body is kept', () => {
  const cmd = ["bash <<'EOF'", 'C:\\Logseq-DB-app\\Logseq.exe show', 'EOF'].join('\n');
  assert.ok(denied(cmd), 'a body bash will execute is a command, not prose');
});

test('other interpreters count as well', () => {
  for (const interp of ['sh', 'zsh', 'node', 'python3', 'perl', 'ruby']) {
    const cmd = [`${interp} <<'EOF'`, 'run C:\\Logseq-DB-app\\Logseq.exe', 'EOF'].join('\n');
    assert.ok(denied(cmd), `${interp} heredoc body must be scanned`);
  }
});

test('an interpreter reached through a pipe still counts', () => {
  const cmd = ["cat <<'EOF' | bash", 'C:\\Logseq-DB-app\\Logseq.exe', 'EOF'].join('\n');
  assert.ok(denied(cmd));
});

test('two heredocs on one line are not modelled, so nothing is stripped', () => {
  const cmd = ["merge <<'A' <<'B'", 'C:\\Logseq-DB-app\\Logseq.exe', 'A', 'B'].join('\n');
  assert.ok(denied(cmd), 'an unmodelled shape must fail closed');
});

test('an unterminated heredoc does not swallow the rest of the command', () => {
  // No closing delimiter: everything after is body. Nothing to scan is the
  // safe reading only because the body could never execute either.
  const cmd = ["cat > f <<'EOF'", 'prose about Logseq.exe'].join('\n');
  assert.ok(!denied(cmd));
});

test('a here-string is not a heredoc', () => {
  // `<<<` must not be parsed as a heredoc opener; the line is scanned intact.
  assert.ok(denied('cat <<< "C:\\Logseq-DB-app\\Logseq.exe"'));
  assert.strictEqual(
    stripHeredocs('cat <<< "run Logseq.exe"'),
    'cat <<< "run Logseq.exe"'
  );
});

test('a command with no heredoc is returned unchanged', () => {
  const cmd = 'logseq show --page Home && echo done';
  assert.strictEqual(stripHeredocs(cmd), cmd);
});

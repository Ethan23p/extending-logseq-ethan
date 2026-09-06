'use strict';

const config = require('./config');
const upstream = require('./upstream');
const scopeMod = require('./scope');
const reads = require('./reads');
const writes = require('./writes');

// Global options that consume the following token.
const VALUE_FLAGS = new Set(['--config', '-g', '--graph', '--root-dir', '--timeout-ms', '-o', '--output']);

function words(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (VALUE_FLAGS.has(a)) { i++; continue; }
    if (a.startsWith('-')) continue;
    out.push(a);
  }
  return out;
}

function flagValue(argv, names, fallback) {
  for (let i = 0; i < argv.length; i++) {
    if (names.includes(argv[i]) && i + 1 < argv.length) return argv[i + 1];
    for (const n of names) if (argv[i].startsWith(n + '=')) return argv[i].slice(n.length + 1);
  }
  return fallback;
}

// Which of the three treatments this invocation gets. Everything not
// recognised as a read or a write passes through untouched — that is most of
// the surface, and it is what keeps the CLI's own documentation authoritative.
function route(argv) {
  if (argv.some((a) => a === '-h' || a === '--help' || a === '--version')) return { kind: 'pass' };

  const w = words(argv);
  if (!w.length) return { kind: 'pass' };

  const [w0, w1, w2] = w;

  if (w0 === 'upsert' || w0 === 'remove') {
    return { kind: 'write', command: `${w0} ${w1 || ''}`.trim() };
  }
  if (w0 === 'graph') {
    if (w1 === 'backup' && (w2 === 'create' || w2 === 'remove')) {
      return { kind: 'write', command: `graph backup ${w2}` };
    }
    if (w1 === 'create' || w1 === 'remove' || w1 === 'import') {
      return { kind: 'write', command: `graph ${w1}` };
    }
    return { kind: 'pass' };
  }
  if (w0 === 'show') return { kind: 'read', command: 'show' };
  if (w0 === 'query') {
    if (w1 === 'list') return { kind: 'pass' }; // lists saved queries, not graph content
    return { kind: 'read', command: 'query' };
  }
  if (w0 === 'search' || w0 === 'list') return { kind: 'read', command: `${w0} ${w1 || ''}`.trim() };

  return { kind: 'pass' };
}

function die(message) {
  process.stderr.write(`bounded-graph-access: ${message}\n`);
  process.exit(1);
}

function emit(result) {
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exit(result.code);
}

function main() {
  let argv = process.argv.slice(2);
  const cfg = config.load();
  const r = route(argv);

  if (r.kind === 'pass') {
    emit(upstream.run(cfg, argv, { stdio: 'inherit' }));
  }

  // The allowed set describes one graph. A command aimed at another graph is
  // outside what this boundary can reason about.
  const graph = flagValue(argv, ['-g', '--graph'], null);
  if (graph !== null && graph !== cfg.graph) {
    die(
      `out of bounds: this boundary describes one graph, "${cfg.graph}", and this command is ` +
      `aimed at "${graph}". Nothing outside that graph can be checked, so nothing was run.`
    );
  }
  // The CLI has no ambient default graph. Filling in the configured one when
  // it is absent removes a papercut and guarantees the command is aimed at the
  // same graph the allowed set describes.
  if (graph === null) argv = argv.concat(['--graph', cfg.graph]);

  const scope = scopeMod.load(cfg);

  if (r.kind === 'write') {
    // Declined before forwarding, so upstream never runs and there is no
    // upstream error for this boundary to have swallowed.
    const verdict = writes.check(cfg, scope, r.command, argv);
    if (!verdict.allow) die(verdict.reason);
    emit(upstream.run(cfg, argv, { stdio: 'inherit' }));
  }

  // Reads: run unchanged, then filter what comes back.
  const mode = flagValue(argv, ['-o', '--output'], 'human');
  const res = upstream.run(cfg, argv);

  // Errors carry no graph content, so they pass through untouched. Query
  // failures print bare on stderr even under --output json, so branch on the
  // exit code rather than on stdout being parseable.
  if (res.code !== 0) emit(res);

  if (mode === 'edn') {
    die(
      `unfilterable: EDN output cannot be checked, because this boundary has no EDN parser ` +
      `and so cannot tell content apart from structure in it. The same result is available ` +
      `in a shape that can be checked: re-run with --output json, or with no --output at all.`
    );
  }

  if (mode === 'json') {
    const out = reads.json(res.stdout, scope);
    if (!out.ok) die(`unfilterable: ${out.reason}.`);
    if (r.command === 'query' && out.stats.sawString && !out.stats.sawId) {
      die(
        `unfilterable: this query returned text with no id attached to it. Every line is ` +
        `checked by the id it carries, so a result with no ids cannot be checked at all. ` +
        `Ask for the id alongside the content, e.g. (pull ?b [:db/id :block/title]).`
      );
    }
    process.stdout.write(out.text + '\n');
    process.stderr.write(res.stderr);
    process.exit(0);
  }

  if (r.command === 'query') {
    // Human `query` prints EDN, which this boundary does not parse. Numbers
    // derived from the graph describe its shape, not its contents, so they pass.
    if (reads.isAggregate(res.stdout)) emit(res);
    die(
      `unfilterable: \`query\` prints EDN when no --output is given, and this boundary has no ` +
      `EDN parser, so it cannot tell which part of the result is content. Re-run with ` +
      `--output json and ask for ids, e.g. (pull ?b [:db/id :block/title]). A query returning ` +
      `only numbers — a count, a max — passes as it is, since a number describes the graph's ` +
      `shape rather than its contents.`
    );
  }

  process.stdout.write(reads.human(res.stdout, scope));
  process.stderr.write(res.stderr);
  process.exit(0);
}

main();

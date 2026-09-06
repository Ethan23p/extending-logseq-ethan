'use strict';

const upstream = require('./upstream');

// A write cannot be judged on its return — the change has already happened by
// the time anything comes back. But a write names its target in argv, so the
// boundary is checked at input, and a write outside it is declined outright
// rather than let through and then hidden.
//
// Every message here has one job: name the rule, say where this command sits
// relative to it, and give a command that works. It assumes no Logseq fluency
// and no knowledge of this package's internals.

const CONTENT = new Set([
  'upsert block', 'upsert page', 'upsert task', 'upsert asset',
  'remove block', 'remove page',
]);

// These alter the graph's schema for everything, not just the workspace, so a
// subtree does not bound them and there is nothing to test against.
const VOCABULARY = new Set([
  'upsert tag', 'upsert property', 'remove tag', 'remove property',
]);

const GRAPH_LEVEL = new Set([
  'graph create', 'graph remove', 'graph import',
  'graph backup create', 'graph backup remove',
]);

// Flags naming a node this command acts on or writes into. `--target-uuid` is
// as legitimate and as bounded as `--target-id`; leaving it out declined a
// perfectly good write for "names no target".
const ID_FLAGS = ['--id', '--target-id'];
const UUID_FLAGS = ['--uuid', '--target-uuid'];
const NAME_FLAGS = ['--target-page', '--page'];
const TARGET_FLAGS = [...ID_FLAGS, ...UUID_FLAGS, ...NAME_FLAGS];

function flagValues(argv, flag) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === flag && i + 1 < argv.length) out.push(argv[i + 1]);
    else if (argv[i].startsWith(flag + '=')) out.push(argv[i].slice(flag.length + 1));
  }
  return out;
}

function parseIds(raw) {
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) return [Number(trimmed)];
  // `--id '[123,456]'` — an EDN/JSON vector of ids.
  const nums = trimmed.match(/\d+/g);
  if (trimmed.startsWith('[') && nums) return nums.map(Number);
  return null; // unrecognised shape — caller declines
}

const Q_BY_UUID = '[:find ?e . :in $ ?u :where [?e :block/uuid ?u]]';
const Q_BY_NAME = '[:find ?e . :in $ ?n :where [?e :block/name ?n]]';

function resolveTargets(cfg, argv) {
  const ids = [];
  const unresolved = [];

  for (const flag of ID_FLAGS) {
    for (const raw of flagValues(argv, flag)) {
      const parsed = parseIds(raw);
      if (parsed) ids.push(...parsed);
      else unresolved.push(`${flag} ${raw} is not an id or a vector of ids`);
    }
  }

  for (const flag of UUID_FLAGS) {
    for (const uuid of flagValues(argv, flag)) {
      const id = upstream.query(cfg, Q_BY_UUID, JSON.stringify([uuid]));
      if (typeof id === 'number') ids.push(id);
      else unresolved.push(`no node has the uuid ${uuid}`);
    }
  }

  for (const flag of NAME_FLAGS) {
    for (const name of flagValues(argv, flag)) {
      const id = upstream.query(cfg, Q_BY_NAME, JSON.stringify([name.toLowerCase()]));
      if (typeof id === 'number') ids.push(id);
      else unresolved.push(`no page is named "${name}"`);
    }
  }

  return { ids, unresolved };
}

// The one piece of orientation every declined write needs: where the writable
// boundary actually is, and a command that lands inside it.
function bearings(cfg, scope) {
  const page = cfg.workspacePage;
  if (!page) return `No workspace page is configured, so no write has anywhere to land.`;
  const root = scope && scope.workspaceRoot;
  const where = root ? `"${page}" (id ${root})` : `"${page}"`;
  return (
    `Writable boundary: the page ${where} and everything beneath it.\n` +
    `Instead: logseq upsert block --target-page "${page}" --content "..."`
  );
}

const decline = (reason) => ({ allow: false, reason });

// Returns {allow:true} or {allow:false, reason}. The reason carries its own
// prefix — `out of bounds:`, `unsupported:` or `unknown target:` — because the
// prefix is the first thing that tells a reader which kind of wall they hit.
function check(cfg, scope, command, argv) {
  if (GRAPH_LEVEL.has(command)) {
    return decline(
      `unsupported: \`${command}\` acts on a whole graph. A graph sits above every subtree, ` +
      `so there is no boundary that could contain this. Nothing was written.`
    );
  }
  if (VOCABULARY.has(command)) {
    return decline(
      `unsupported: \`${command}\` changes the graph's vocabulary. Tags and properties are ` +
      `graph-wide — the change would show up everywhere, not only inside the writable ` +
      `subtree — so no boundary can bound it. Nothing was written.`
    );
  }
  if (!CONTENT.has(command)) {
    return decline(
      `unsupported: \`${command}\` is not a write command this boundary recognises, so it ` +
      `cannot be checked. Recognised writes: ${[...CONTENT].join(', ')}.`
    );
  }

  const hasId = flagValues(argv, '--id').length > 0;
  const pageNames = flagValues(argv, '--page');

  // `upsert page` has no target flags at all — verified against the live CLI,
  // which offers only `--id` and `--page`. On this one command `--page` names
  // the page being written, not a place to write into. So an unresolvable
  // `--page` with no `--id` is a request to create a page, and a page created
  // that way has no parent: it lands outside every subtree by construction.
  // This used to fall out of the generic resolution branch, which reached the
  // right answer for the wrong reason and could not explain itself.
  if (command === 'upsert page' && !hasId && pageNames.length) {
    const missing = [];
    for (const name of pageNames) {
      const id = upstream.query(cfg, Q_BY_NAME, JSON.stringify([name.toLowerCase()]));
      if (typeof id !== 'number') missing.push(name);
    }
    if (missing.length) {
      return decline(
        `out of bounds: \`upsert page --page "${missing[0]}"\` would create a new page. ` +
        `A page created this way has no parent, so it sits outside every subtree — ` +
        `including the one this boundary can write to. Nothing was written.\n` +
        bearings(cfg, scope)
      );
    }
  }

  const named = TARGET_FLAGS.some((f) => flagValues(argv, f).length > 0);
  if (!named) {
    return decline(
      `out of bounds: \`${command}\` names no target, so the new node would be free-standing. ` +
      `A free-standing node has no parent and belongs to no subtree, which leaves nothing ` +
      `for this boundary to check it against. Nothing was written.\n` +
      bearings(cfg, scope)
    );
  }

  const { ids, unresolved } = resolveTargets(cfg, argv);
  if (unresolved.length) {
    return decline(
      `unknown target: ${unresolved.join('; ')}. The target of a write must already exist. ` +
      `Nothing was written.\n` +
      bearings(cfg, scope)
    );
  }
  if (!ids.length) {
    return decline(
      `unknown target: \`${command}\` named a target that resolved to nothing. ` +
      `Nothing was written.\n` + bearings(cfg, scope)
    );
  }

  const outside = ids.filter((id) => !scope.workspace.has(id));
  if (outside.length) {
    const plural = outside.length > 1;
    return decline(
      `out of bounds: ${plural ? 'nodes' : 'node'} ${outside.join(', ')} ` +
      `${plural ? 'are' : 'is'} outside the writable subtree. Reading is wider than ` +
      `writing here: plenty of the graph can be read, and only this one subtree written. ` +
      `Nothing was written.\n` +
      bearings(cfg, scope)
    );
  }

  return { allow: true };
}

module.exports = { check, bearings, CONTENT, VOCABULARY, GRAPH_LEVEL, TARGET_FLAGS };

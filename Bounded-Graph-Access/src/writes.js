'use strict';

const upstream = require('./upstream');

// A write cannot be judged on its return — the change has already happened by
// the time anything comes back. But a write names its target in argv, so the
// boundary is checked at input, and a write outside it is declined outright
// rather than let through and then hidden.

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

const TARGET_FLAGS = ['--id', '--target-id', '--uuid', '--target-page', '--page'];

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

  for (const raw of [...flagValues(argv, '--id'), ...flagValues(argv, '--target-id')]) {
    const parsed = parseIds(raw);
    if (parsed) ids.push(...parsed);
    else unresolved.push(`--id/--target-id ${raw}`);
  }

  for (const uuid of flagValues(argv, '--uuid')) {
    const id = upstream.query(cfg, Q_BY_UUID, JSON.stringify([uuid]));
    if (typeof id === 'number') ids.push(id);
    else unresolved.push(`--uuid ${uuid}`);
  }

  for (const name of [...flagValues(argv, '--target-page'), ...flagValues(argv, '--page')]) {
    const id = upstream.query(cfg, Q_BY_NAME, JSON.stringify([name.toLowerCase()]));
    if (typeof id === 'number') ids.push(id);
    else unresolved.push(`page "${name}"`);
  }

  return { ids, unresolved };
}

function decline(reason) {
  return { allow: false, reason };
}

// Returns {allow:true} or {allow:false, reason}.
function check(cfg, scope, command, argv) {
  if (GRAPH_LEVEL.has(command)) {
    return decline(`\`${command}\` operates on whole graphs and is outside the workspace boundary entirely.`);
  }
  if (VOCABULARY.has(command)) {
    return decline(
      `\`${command}\` changes the graph's vocabulary for everything, not just the workspace, ` +
      `so workspace membership cannot bound it.`
    );
  }
  if (!CONTENT.has(command)) {
    // Unknown write surface — a new subcommand, or a rename. Deny by default.
    return decline(`\`${command}\` is not a recognised write command; declining rather than guessing.`);
  }

  const named = TARGET_FLAGS.some((f) => flagValues(argv, f).length > 0);
  if (!named) {
    return decline(
      `\`${command}\` names no target. A new free-standing node sits outside every subtree, ` +
      `so there is nothing to check. Create it under a workspace node with --target-id.`
    );
  }

  const { ids, unresolved } = resolveTargets(cfg, argv);
  if (unresolved.length) {
    return decline(`cannot resolve ${unresolved.join(', ')} to an id; declining rather than guessing.`);
  }
  if (!ids.length) {
    return decline(`no target resolved for \`${command}\`.`);
  }

  const outside = ids.filter((id) => !scope.workspace.has(id));
  if (outside.length) {
    return decline(
      `target${outside.length > 1 ? 's' : ''} ${outside.join(', ')} ` +
      `${outside.length > 1 ? 'are' : 'is'} outside the workspace boundary.`
    );
  }

  return { allow: true };
}

module.exports = { check, CONTENT, VOCABULARY, GRAPH_LEVEL };

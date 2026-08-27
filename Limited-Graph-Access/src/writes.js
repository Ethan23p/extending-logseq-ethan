'use strict';

// The write rule: agent writes must land under one workspace root.
//
// Deliberately a separate, much simpler mechanism than read scoping. Write
// limiting is call-level — "does this target something under the workspace
// root?" is answerable from the arguments alone, before the call, with no result
// filtering at all. ADR-0003.
//
// Ethan's reason is not primarily safety: he wants every node outside that root
// to have been placed by his own keystrokes. So this refuses anything it cannot
// positively confirm, including op shapes it does not recognise. For reads that
// posture would be over-strict; for writes it is the point.

const transit = require('transit-js');
const edn = require('./edn');
const tv = require('./tv');
const upstream = require('./upstream');

// Outliner ops whose target we know how to locate. Anything absent is refused
// rather than guessed at — this list came from observing real CLI writes, not
// from documentation, so treat it as incomplete by construction.
const TARGETED_OPS = {
  'insert-blocks': 1,   // [blocks, targetUuid, opts]
  'move-blocks': 1,     // [blockUuids, targetUuid, opts]
  'save-block': 0,      // [block, opts]
  'delete-blocks': 0,   // [blockUuids, opts]
};

/**
 * Node ids under a workspace root: tagged with one, or descended from something
 * that is.
 *
 * Deliberately `:block/tags` and not `:block/refs`, which is what the read
 * policy uses. Association collapse says mentioning a concept associates you
 * with it — sound for deciding what an agent may *read*, and wrong here, since
 * it would let any node that happens to mention the workspace become writable.
 * Write containment is structural.
 */
async function workspaceClosure(baseUrl, graph, config) {
  const titles = config.workspaceTargets.map((t) => JSON.stringify(t)).join(' ');
  const rootIds = tv.col0(await upstream.query(baseUrl, graph, edn.read(
    `[:find ?t :where [?t :block/title ?title] [(contains? #{${titles}} ?title)]]`), []));

  if (!rootIds.length) {
    return { root: null, members: new Set(), missing: true };
  }

  const tagged = tv.col0(await upstream.query(baseUrl, graph, edn.read(
    `[:find ?b :where [?b :block/tags ?t] [(contains? #{${rootIds.join(' ')}} ?t)]]`), []));

  const parentEdges = tv.rows(await upstream.query(baseUrl, graph,
    edn.read('[:find ?c ?p :where [?c :block/parent ?p]]'), []));

  const kids = new Map();
  for (const [child, parent] of parentEdges) {
    if (!kids.has(parent)) kids.set(parent, []);
    kids.get(parent).push(child);
  }

  const members = new Set([...rootIds, ...tagged]);
  const stack = [...members];
  while (stack.length) {
    const n = stack.pop();
    for (const c of kids.get(n) || []) {
      if (!members.has(c)) { members.add(c); stack.push(c); }
    }
  }
  return { root: rootIds, members, missing: false };
}

function uuidString(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return v;
  if (transit.isUUID && transit.isUUID(v)) return v.toString();
  if (v.toString) {
    const s = v.toString();
    return /^[0-9a-f-]{36}$/i.test(s) ? s : null;
  }
  return null;
}

/** Resolve a block uuid to its db id, or null. */
async function resolveUuid(baseUrl, graph, uuid) {
  const q = edn.read('[:find ?b :in $ ?u :where [?b :block/uuid ?u]]');
  const rows = tv.col0(await upstream.query(baseUrl, graph, q, [uuid]));
  return rows.length ? rows[0] : null;
}

/**
 * Decide whether an `apply-outliner-ops` call may proceed.
 *
 * Returns `{ allowed, reason }`. Never throws on odd input — an unrecognised
 * shape is a refusal with an explanation, not a crash.
 */
async function checkOutlinerOps(args, ctx) {
  const ops = Array.isArray(args) && Array.isArray(args[1]) ? args[1] : null;
  if (!ops) {
    return { allowed: false, reason: 'the write could not be parsed, so it cannot be confirmed to target the workspace root' };
  }

  for (const op of ops) {
    if (!Array.isArray(op) || op.length < 2) {
      return { allowed: false, reason: 'an operation in this write could not be parsed' };
    }
    const name = transit.isKeyword(op[0]) ? tv.kwName(op[0]) : String(op[0]);
    const opArgs = op[1];

    if (name === 'create-page') {
      return {
        allowed: false,
        reason: `creating a page puts a node outside "${ctx.config.workspaceTargets.join(" or ")}". ` +
          'Insert under the workspace root instead, or ask Ethan to create the page.',
      };
    }

    if (!(name in TARGETED_OPS)) {
      return {
        allowed: false,
        reason: `the outliner operation "${name}" is not one the write gate knows how to check. ` +
          'Refused rather than guessed at.',
      };
    }

    const targetIdx = TARGETED_OPS[name];
    const target = Array.isArray(opArgs) ? opArgs[targetIdx] : null;
    const uuids = collectUuids(target);

    if (!uuids.length) {
      return { allowed: false, reason: `"${name}" carried no target this gate could identify` };
    }

    for (const uuid of uuids) {
      const id = await ctx.resolve(uuid);
      if (id === null) {
        return { allowed: false, reason: `the target of "${name}" could not be resolved to a node` };
      }
      if (!ctx.workspace.members.has(id)) {
        return {
          allowed: false,
          reason: `writes must land under "${ctx.config.workspaceTargets.join(" or ")}". ` +
            'Put the content there and Ethan will move it if it belongs elsewhere — ' +
            'that manual step is deliberate.',
        };
      }
    }
  }

  return { allowed: true };
}

function collectUuids(v, acc = []) {
  if (v === null || v === undefined) return acc;
  const s = uuidString(v);
  if (s) { acc.push(v); return acc; }
  if (Array.isArray(v)) { for (const item of v) collectUuids(item, acc); return acc; }
  return acc;
}

module.exports = { workspaceClosure, checkOutlinerOps, resolveUuid, uuidString, TARGETED_OPS };

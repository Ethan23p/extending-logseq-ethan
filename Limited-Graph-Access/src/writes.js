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

// Where each op carries the nodes it acts on, by argument position.
//
// Every entry is backed by a real payload in test/fixtures/outliner-ops.json,
// captured from the CLI rather than inferred. That matters: the previous table
// held one index per op and was assembled by watching a few writes, so it
// checked `move-blocks`'s destination and not its sources, and looked for a uuid
// where `save-block` puts a map. Positions hold a uuid, a list of them, or a map
// carrying `:block/uuid` — `collectUuids` handles all three, because the ops
// genuinely differ.
const OP_TARGETS = {
  'insert-blocks': [1],          // [blocks, destination, opts]
  'move-blocks': [0, 1],         // [sources, destination, opts] — both endpoints
  'delete-blocks': [0],          // [uuids, opts]
  'save-block': [0],             // [blockMap, opts] — the uuid is inside the map
  'batch-set-property': [0],     // [uuids, property, value, opts] — tagging is one of these
  'batch-remove-property': [0],  // [uuids, property]
  'delete-page': [0],            // [uuid, opts] — a bare uuid, not a list
};

// Ops refused by name, each for its own reason. Unrecognised ops are refused
// too, so this table is about *saying why* — except for the last two, where
// being explicit is the whole point: they are escape hatches inside the one
// admitted method, and a gate that let them through by accident today would let
// them through by design tomorrow. ADR-0003, CLAUDE.md fact 14.
const REFUSED_OPS = {
  'create-page': 'creating a page puts a node outside the workspace, and the op ' +
    'carries no target that could say otherwise. Insert under the workspace ' +
    'instead, or ask Ethan to create the page. (This also covers creating a tag, ' +
    'which Logseq models as a page.)',
  transact: 'this op carries raw transaction data, which can write anywhere in ' +
    'the graph and cannot be checked against the workspace at all.',
  'batch-import-edn': 'bulk import bypasses every per-node check this gate makes.',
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The canonical uuid string of a value, or null if it is not one.
 *
 * Explicitly not a `toString()` sniff. It used to be, and a single-element array
 * fooled it: `Array.prototype.toString` joins its elements, so `[uuid]`
 * stringifies to exactly one valid uuid. `collectUuids` then carried the *array*
 * forward as if it were the uuid, and the graph — which is handed the value
 * verbatim as a query input — matched nothing. Every list-shaped op failed live
 * while passing its tests, because the test resolver stringified its argument the
 * same lenient way and so could not tell the two apart. Found 2026-08-27 by
 * running real writes through the proxy; see RADAR §2.
 */
function uuidString(v) {
  if (typeof v === 'string') return UUID_RE.test(v) ? v : null;
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
  if (transit.isUUID(v)) return v.toString();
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

    if (name in REFUSED_OPS) {
      return { allowed: false, reason: `"${name}" is refused: ${REFUSED_OPS[name]}` };
    }

    if (!(name in OP_TARGETS)) {
      return {
        allowed: false,
        reason: `the outliner operation "${name}" is not one the write gate knows how to check. ` +
          'Refused rather than guessed at.',
      };
    }

    // Every listed position, not just one. `move-blocks` is why: its sources sit
    // at arg 0 and its destination at arg 1, and checking only the destination
    // let an agent lift any node in the graph into the workspace. Both endpoints
    // inside, in both directions — settled 2026-08-27, ADR-0003.
    for (const idx of OP_TARGETS[name]) {
      const target = Array.isArray(opArgs) ? opArgs[idx] : null;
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
  }

  return { allowed: true };
}

/**
 * The uuids an argument names, whatever container it arrived in.
 *
 * A map contributes its own `:block/uuid` and nothing else — deliberately no
 * recursion into its values. `save-block`'s argument is a block map that also
 * carries `:block/page`, `:block/parent` and friends, and harvesting uuids out of
 * those would check nodes the op is not writing to. A map with no `:block/uuid`
 * yields nothing, which the caller reads as "no identifiable target" and refuses.
 */
function collectUuids(v, acc = []) {
  if (v === null || v === undefined) return acc;
  // Normalised to a transit UUID rather than passed along as-is: these go
  // straight to the graph as query inputs, and a uuid that arrived as a plain
  // string matches nothing there.
  const s = uuidString(v);
  if (s) { acc.push(transit.isUUID(v) ? v : transit.uuid(s)); return acc; }
  if (Array.isArray(v)) { for (const item of v) collectUuids(item, acc); return acc; }
  if (transit.isMap(v)) {
    let own = null;
    v.forEach((val, key) => {
      if (transit.isKeyword(key) && tv.kwName(key) === 'block/uuid') own = val;
    });
    // Back through the scalar branch so the map's uuid is normalised the same way.
    if (own !== null && uuidString(own)) collectUuids(own, acc);
    return acc;
  }
  return acc;
}

module.exports = {
  workspaceClosure, checkOutlinerOps, resolveUuid, uuidString, collectUuids,
  OP_TARGETS, REFUSED_OPS,
};

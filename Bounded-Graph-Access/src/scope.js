'use strict';

const fs = require('fs');
const upstream = require('./upstream');

const Q_MAX_UPDATED = '[:find (max ?t) . :where [?b :block/updated-at ?t]]';
const Q_PARENT_EDGES = '[:find ?c ?p :where [?c :block/parent ?p]]';
// Stored on the *referring* node and pointing at the target, so this is the
// direction in which the pointer was deliberately made. What the Logseq UI
// calls Linked References is the reverse index over the same attribute.
const Q_REF_EDGES = '[:find ?b ?r :where [?b :block/refs ?r]]';
const Q_TAGGED = '[:find [?b ...] :in $ [?name ...] :where [?t :block/name ?name] [?b :block/tags ?t]]';
const Q_PAGE_BY_NAME = '[:find ?e . :in $ ?name :where [?e :block/name ?name]]';
const Q_NAMED = '[:find [?e ...] :where [?e :block/name]]';
const Q_PAGE_TITLES = '[:find ?e ?t :where [?e :block/name] [?e :block/title ?t]]';

// Bumped whenever the shape of the closure changes, so an upgrade invalidates
// a cache computed under the old rules rather than trusting it.
const SCHEMA = 2;

// Descendants of every seed, seeds included. Done over a flat edge list in JS
// rather than with recursive Datalog rules: ~10x faster, same answer.
function descendants(childrenOf, seeds) {
  const out = new Set();
  const stack = seeds.slice();
  while (stack.length) {
    const id = stack.pop();
    if (out.has(id)) continue;
    out.add(id);
    const kids = childrenOf.get(id);
    if (kids) for (const k of kids) if (!out.has(k)) stack.push(k);
  }
  return out;
}

// Ancestors of every seed, seeds NOT included — they are already in scope in
// their own right. An ancestor is admitted only as provenance: it is not an
// anchor, so its other descendants do not follow.
function ancestors(parentOf, seeds) {
  const out = new Set();
  for (const seed of seeds) {
    let id = parentOf.get(seed);
    while (id !== undefined && !out.has(id)) {
      out.add(id);
      id = parentOf.get(id);
    }
  }
  return out;
}

function index(edges) {
  const forward = new Map(); // child -> parent
  const reverse = new Map(); // parent -> children, target -> referrers
  for (const [from, to] of edges) {
    forward.set(from, to);
    let back = reverse.get(to);
    if (!back) reverse.set(to, (back = []));
    back.push(from);
  }
  return { forward, reverse };
}

// Every node pointing at any of `targets`. One hop, deliberately: the result
// is never fed back in.
function referrers(referrersOf, targets) {
  const out = new Set();
  for (const t of targets) {
    const back = referrersOf.get(t);
    if (back) for (const r of back) out.add(r);
  }
  return out;
}

// The whole set model, as a pure function of facts about the graph. Kept apart
// from `compute` so it can be tested without a live graph.
//
//   anchor   = carries an include tag, or is the workspace node, or refs one
//              of those two. The third case is one hop, not recursive: a node
//              admitted by reference does not itself admit its referrers.
//   in scope = every anchor, every descendant of an anchor, every ancestor of
//              an anchor.
//   excluded = every node carrying an exclude tag and its descendants, plus
//              every node refing such a node whose title is its content, and
//              those nodes' descendants. Subtracted last — exclude wins.
//
// `includeAll` replaces the anchor half entirely: everything that is not
// excluded. That is a posture, not a very long tag list, so it is expressed as
// a predicate rather than by materialising every id in the graph.
function closure({ parentEdges, refEdges, includeSeeds, excludeSeeds, workspaceSeeds, named, includeAll }) {
  const { forward: parentOf, reverse: childrenOf } = index(parentEdges || []);
  const { reverse: referrersOf } = index(refEdges || []);
  const namedSet = named instanceof Set ? named : new Set(named || []);

  let inScope = null;
  if (!includeAll) {
    // Rules (1) and (2). Only these admit by reference — not their
    // descendants, and not anything admitted by rule (3).
    const base = new Set([...(includeSeeds || []), ...(workspaceSeeds || [])]);
    // Rule (3).
    const anchors = new Set([...base, ...referrers(referrersOf, base)]);
    const anchorList = Array.from(anchors);

    inScope = descendants(childrenOf, anchorList);
    for (const id of ancestors(parentOf, anchorList)) inScope.add(id);
  }

  const outSet = descendants(childrenOf, Array.from(excludeSeeds || []));

  // The refs-to-excluded rule, closing the one leak the rendering cannot: a
  // line refing an excluded node whose title *is* its content renders that
  // content inline, on a line carrying an allowed id and therefore passing the
  // filter verbatim. An excluded node with a name is fine — a name is not
  // content, and naming the holes helps the agent behave well around them.
  //
  // Computed against the tag-derived closure only, so it does not cascade: a
  // node refing a node withheld by *this* rule is not itself withheld.
  const anonymous = [];
  for (const id of outSet) if (!namedSet.has(id)) anonymous.push(id);
  const tainted = referrers(referrersOf, anonymous);
  for (const id of descendants(childrenOf, Array.from(tainted))) outSet.add(id);

  const allowed = new Set();
  if (inScope) for (const id of inScope) if (!outSet.has(id)) allowed.add(id);

  return {
    allowAll: Boolean(includeAll),
    allowed,
    excluded: outSet,
    // The one honest answer to "is this id visible", whichever posture is in
    // force. Callers holding a materialised set can use `allowed` directly;
    // everything else should ask this.
    admits: includeAll ? (id) => !outSet.has(id) : (id) => allowed.has(id),
    // The write boundary stays the workspace subtree and nothing else.
    // Ancestors and reference-admitted anchors widen what may be *read*; they
    // must never widen what may be written.
    workspace: descendants(childrenOf, Array.from(workspaceSeeds || [])),
    // Carried explicitly rather than recovered from the set's iteration
    // order, because a declined write quotes it back as the writable boundary.
    workspaceRoot: (workspaceSeeds || [])[0] !== undefined ? workspaceSeeds[0] : null,
  };
}

function compute(cfg) {
  const parentEdges = upstream.query(cfg, Q_PARENT_EDGES) || [];
  const refEdges = upstream.query(cfg, Q_REF_EDGES) || [];
  const excludeSeeds = upstream.query(cfg, Q_TAGGED, JSON.stringify([cfg.excludeTags])) || [];
  const named = upstream.query(cfg, Q_NAMED) || [];

  // Under `includeAll` there is no include closure to compute, so the queries
  // feeding it are not run at all.
  const includeSeeds = cfg.includeAll
    ? []
    : upstream.query(cfg, Q_TAGGED, JSON.stringify([cfg.includeTags])) || [];

  const workspaceRoot = cfg.workspacePage
    ? upstream.query(cfg, Q_PAGE_BY_NAME, JSON.stringify([cfg.workspacePage]))
    : undefined;
  const workspaceSeeds = typeof workspaceRoot === 'number' ? [workspaceRoot] : [];

  const sets = closure({
    parentEdges, refEdges, includeSeeds, excludeSeeds, workspaceSeeds, named,
    includeAll: cfg.includeAll,
  });

  // Page titles are names, not content, so a withheld page may be named.
  // Blocks are deliberately absent from this map.
  const pageTitles = {};
  for (const [id, title] of upstream.query(cfg, Q_PAGE_TITLES) || []) {
    if (!sets.admits(id)) pageTitles[id] = title;
  }

  // The excluded set is kept, not discarded, so the read side can tell a
  // deliberately excluded node apart from one that was simply never included.
  // Both are withheld from a return; only one carries a #private-style
  // decision.
  return {
    allowAll: sets.allowAll,
    allowed: Array.from(sets.allowed),
    excluded: Array.from(sets.excluded),
    workspace: Array.from(sets.workspace),
    workspaceRoot: sets.workspaceRoot,
    pageTitles,
  };
}

function load(cfg) {
  const stamp = upstream.query(cfg, Q_MAX_UPDATED);

  let cached = null;
  try {
    cached = JSON.parse(fs.readFileSync(cfg.cachePath, 'utf8'));
  } catch (e) {
    cached = null;
  }

  // Inequality, not ">": a deletion lowers the max.
  if (cached && cached.stamp === stamp && cached.config === signature(cfg)) {
    return hydrate(cached);
  }

  const fresh = compute(cfg);
  fresh.stamp = stamp;
  fresh.config = signature(cfg);
  try {
    fs.writeFileSync(cfg.cachePath, JSON.stringify(fresh));
  } catch (e) {
    // A cache we cannot write is a performance problem, not a correctness one.
  }
  return hydrate(fresh);
}

// Changing what counts as included must invalidate the cache — and so must
// changing the rules by which it is computed, which is what SCHEMA covers.
function signature(cfg) {
  return JSON.stringify([
    SCHEMA, cfg.graph, cfg.includeTags, Boolean(cfg.includeAll), cfg.excludeTags, cfg.workspacePage,
  ]);
}

function hydrate(raw) {
  const excluded = new Set(raw.excluded || []);
  // Under `includeAll` the allowed set was never materialised, so the thing
  // the read side asks `.has()` of is the predicate instead. Same interface,
  // no universe to enumerate.
  const allowed = raw.allowAll
    ? { has: (id) => !excluded.has(id) }
    : new Set(raw.allowed);
  return {
    allowAll: Boolean(raw.allowAll),
    allowed,
    excluded,
    workspace: new Set(raw.workspace),
    workspaceRoot: raw.workspaceRoot === undefined ? null : raw.workspaceRoot,
    pageTitles: raw.pageTitles || {},
  };
}

module.exports = { load, compute, closure, descendants, ancestors, SCHEMA };

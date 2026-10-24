'use strict';

const fs = require('fs');
const upstream = require('./upstream');

const Q_MAX_UPDATED = '[:find (max ?t) . :where [?b :block/updated-at ?t]]';
const Q_PARENT_EDGES = '[:find ?c ?p :where [?c :block/parent ?p]]';
const Q_LINK_EDGES = '[:find ?e ?t :where [?e :block/link ?t]]';
const Q_TAGGED ='[:find [?b ...] :in $ [?name ...] :where [?t :block/name ?name] [?b :block/tags ?t]]';
const Q_PAGE_BY_NAME = '[:find ?e . :in $ ?name :where [?e :block/name ?name]]';
const Q_PAGE_TITLES = '[:find ?e ?t :where [?e :block/name] [?e :block/title ?t]]';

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

// An embed is a block whose :block/link points at its source; the CLI renders
// the source's subtree in place under it. Embedding something on an included
// page is the user associating it, so the source subtree joins `allowed` —
// transitively, since embedded content can embed in turn. Deny still wins.
//
// Hosts inside the workspace never widen scope. The workspace is the one place
// an agent can write, and an embed it authored there would otherwise be a way
// to read anything not excluded.
function withEmbeds(childrenOf, allowed, outSet, wsSet, linkEdges) {
  const linksFrom = new Map();
  for (const [host, source] of linkEdges) {
    let ts = linksFrom.get(host);
    if (!ts) linksFrom.set(host, (ts = []));
    ts.push(source);
  }
  const follows = (id) => linksFrom.has(id) && !wsSet.has(id);

  const stack = [];
  for (const id of allowed) if (follows(id)) stack.push(id);
  while (stack.length) {
    for (const source of linksFrom.get(stack.pop())) {
      if (allowed.has(source) || outSet.has(source)) continue;
      for (const id of descendants(childrenOf, [source])) {
        if (allowed.has(id) || outSet.has(id)) continue;
        allowed.add(id);
        if (follows(id)) stack.push(id);
      }
    }
  }
  return allowed;
}

function compute(cfg) {
  const edges = upstream.query(cfg, Q_PARENT_EDGES) || [];
  const childrenOf = new Map();
  for (const [child, parent] of edges) {
    let kids = childrenOf.get(parent);
    if (!kids) childrenOf.set(parent, (kids = []));
    kids.push(child);
  }

  const included = upstream.query(cfg, Q_TAGGED, JSON.stringify([cfg.includeTags])) || [];
  const excluded = upstream.query(cfg, Q_TAGGED, JSON.stringify([cfg.excludeTags])) || [];

  const workspaceRoot = cfg.workspacePage
    ? upstream.query(cfg, Q_PAGE_BY_NAME, JSON.stringify([cfg.workspacePage]))
    : undefined;
  const workspaceSeeds = typeof workspaceRoot === 'number' ? [workspaceRoot] : [];

  const inSet = descendants(childrenOf, included);
  const outSet = descendants(childrenOf, excluded);
  const wsSet = descendants(childrenOf, workspaceSeeds);

  // visible = (included ∪ workspace) − excluded. Deny wins.
  const allowed = new Set();
  for (const id of inSet) if (!outSet.has(id)) allowed.add(id);
  for (const id of wsSet) if (!outSet.has(id)) allowed.add(id);
  withEmbeds(childrenOf, allowed, outSet, wsSet, upstream.query(cfg, Q_LINK_EDGES) || []);

  // Page titles are names, not content, so a withheld page may be named.
  // Blocks are deliberately absent from this map.
  const pageTitles = {};
  for (const [id, title] of upstream.query(cfg, Q_PAGE_TITLES) || []) {
    if (!allowed.has(id)) pageTitles[id] = title;
  }

  // outSet is kept, not discarded, so the read side can tell a deliberately
  // excluded node apart from one that was simply never included. Both are
  // withheld from a return; only one carries a #private-style decision.
  return {
    allowed: Array.from(allowed),
    excluded: Array.from(outSet),
    workspace: Array.from(wsSet),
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

// Changing what counts as included must invalidate the cache too — the rule
// itself as well as its inputs, hence RULES.
const RULES = 2; // 2: embeds inherit their host's scope
function signature(cfg) {
  return JSON.stringify([RULES, cfg.graph, cfg.includeTags, cfg.excludeTags, cfg.workspacePage]);
}

function hydrate(raw) {
  return {
    allowed: new Set(raw.allowed),
    excluded: new Set(raw.excluded || []),
    workspace: new Set(raw.workspace),
    pageTitles: raw.pageTitles || {},
  };
}

module.exports = { load, compute, descendants, withEmbeds };

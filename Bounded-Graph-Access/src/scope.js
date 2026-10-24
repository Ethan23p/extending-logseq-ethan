'use strict';

const fs = require('fs');
const upstream = require('./upstream');

const Q_MAX_UPDATED = '[:find (max ?t) . :where [?b :block/updated-at ?t]]';
const Q_PARENT_EDGES = '[:find ?c ?p :where [?c :block/parent ?p]]';
const Q_LINK_EDGES = '[:find ?e ?t :where [?e :block/link ?t]]';
const Q_PAGE_REF_EDGES = '[:find ?b ?p :where [?b :block/refs ?p] [?p :block/name]]';
const Q_ALIAS_EDGES = '[:find ?p ?a :where [?p :block/alias ?a]]';
const Q_TAGGED ='[:find [?b ...] :in $ [?name ...] :where [?t :block/name ?name] [?b :block/tags ?t]]';
const Q_TAG_PAGES = '[:find [?t ...] :in $ [?name ...] :where [?t :block/name ?name]]';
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

// Beyond tags, the user associates content with an included page in three ways,
// and each pulls a subtree into `allowed`. Deny still wins throughout.
//
// - Embeds. A block whose :block/link points at a source renders that source's
//   subtree in place, so an embed under included content brings the source in.
//   Hosts inside the workspace are not followed: the workspace is the one place
//   an agent writes, and an embed it authored there would otherwise be a way to
//   read anything not excluded.
// - References. A block that references an included page — notes written in a
//   journal under [[That Page]] — joins with its descendants. Only blocks outside
//   the workspace can be pulled in this way, so every one was user-authored.
// - Aliases. An alias stands for its page, so the two share a disposition.
//
// Each rule can feed the others (an embedded page gains references; a
// referencing block embeds), so they run to a fixed point.
function widen(childrenOf, allowed, outSet, wsSet, edges) {
  const { links = [], refs = [], aliases = [], pages = new Set() } = edges;
  const add = (seed) => {
    let grew = false;
    for (const id of descendants(childrenOf, [seed])) {
      if (allowed.has(id) || outSet.has(id)) continue;
      allowed.add(id);
      grew = true;
    }
    return grew;
  };
  const anchor = (id) => pages.has(id) && allowed.has(id);

  let grew = true;
  while (grew) {
    grew = false;
    for (const [host, source] of links) {
      if (allowed.has(host) && !wsSet.has(host) && !allowed.has(source)) grew = add(source) || grew;
    }
    for (const [page, alias] of aliases) {
      if (anchor(page) && !allowed.has(alias)) grew = add(alias) || grew;
      if (anchor(alias) && !allowed.has(page)) grew = add(page) || grew;
    }
    for (const [block, page] of refs) {
      if (anchor(page) && !allowed.has(block)) grew = add(block) || grew;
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

  // A tag's own page shares its disposition. Its description, and the overview
  // of everything carrying it, are where the user reads the tag as a whole.
  const tagged = (names) => [
    ...(upstream.query(cfg, Q_TAGGED, JSON.stringify([names])) || []),
    ...(upstream.query(cfg, Q_TAG_PAGES, JSON.stringify([names])) || []),
  ];
  const included = tagged(cfg.includeTags);
  const excluded = tagged(cfg.excludeTags);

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
  const titled = upstream.query(cfg, Q_PAGE_TITLES) || [];
  widen(childrenOf, allowed, outSet, wsSet, {
    links: upstream.query(cfg, Q_LINK_EDGES) || [],
    refs: upstream.query(cfg, Q_PAGE_REF_EDGES) || [],
    aliases: upstream.query(cfg, Q_ALIAS_EDGES) || [],
    pages: new Set(titled.map(([id]) => id)),
  });

  // Page titles are names, not content, so a withheld page may be named.
  // Blocks are deliberately absent from this map.
  const pageTitles = {};
  for (const [id, title] of titled) {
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
const RULES = 4; // 2: embeds; 3: page references and aliases; 4: tag pages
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

module.exports = { load, compute, descendants, widen };

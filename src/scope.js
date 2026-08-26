'use strict';

// Computing the scope set: which node ids an agent may see.
//
// Everything here follows ADR-0006 — fetch flat inputs, close over them in JS.
// The recursive-rule equivalent takes ~2.6s per policy set; this takes ~64ms of
// closure over ~48k edges. It also means we never depend on Logseq's shipped
// rules being appended for us, which the CLI does but a direct /v1/invoke caller
// has to do itself.
//
// The price is that `tags`, `class-extends` and `parent` semantics are
// reimplemented here. test/parity.test.js asserts this agrees with Logseq's own
// rules; if that test fails, believe Logseq and fix this file.

const edn = require('./edn');
const tv = require('./tv');
const upstream = require('./upstream');

const Q = {
  // Every tagged-with edge in the graph, as [node, tag] pairs.
  tagEdges: '[:find ?b ?t :where [?b :block/tags ?t]]',
  // Tag inheritance, as [subtag, supertag] pairs. The only inheritance Logseq has.
  extendsEdges: '[:find ?c ?p :where [?c :logseq.property.class/extends ?p]]',
  // The containment hierarchy, as [child, parent] pairs.
  parentEdges: '[:find ?c ?p :where [?c :block/parent ?p]]',
  // Link nodes and what they point at. These have empty titles and borrow their
  // content, so they must be judged by their target — see VIABILITY §3.
  linkEdges: '[:find ?b ?t :where [?b :block/link ?t]]',
  // Change probe. Compared for inequality, not increase: deleting the node that
  // holds the maximum lowers it.
  maxUpdated: '[:find (max ?t) :where [?b :block/updated-at ?t]]',
};

function titleQuery(titles) {
  const lits = titles.map((t) => JSON.stringify(t)).join(' ');
  return `[:find ?t :where [?t :block/title ?title] [(contains? #{${lits}} ?title)]]`;
}

function refsQuery(ids) {
  const lits = ids.join(' ');
  return `[:find ?b :where [?b :block/refs ?d] [(contains? #{${lits}} ?d)]]`;
}

/** Transitive closure downward through an index, starting from seeds. */
function spread(seeds, childIndex) {
  const out = new Set(seeds);
  const stack = [...seeds];
  while (stack.length) {
    const n = stack.pop();
    const kids = childIndex.get(n);
    if (!kids) continue;
    for (const k of kids) {
      if (!out.has(k)) { out.add(k); stack.push(k); }
    }
  }
  return out;
}

function indexBy(pairs, keyIdx, valIdx) {
  const m = new Map();
  for (const p of pairs) {
    const k = p[keyIdx];
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(p[valIdx]);
  }
  return m;
}

/** Fetch every flat input the closure needs, in one batch. */
async function fetchInputs(baseUrl, graph, config) {
  const run = (q, inputs) => upstream.query(baseUrl, graph, edn.read(q), inputs);
  const [tagEdges, extendsEdges, parentEdges, linkEdges, allowTagNodes, denyTagNodes,
         workspaceRootNodes, refNodes, maxUpdated] =
    await Promise.all([
      run(Q.tagEdges), run(Q.extendsEdges), run(Q.parentEdges), run(Q.linkEdges),
      run(titleQuery(config.allowTags)),
      run(titleQuery(config.denyTags)),
      run(titleQuery([config.workspaceRootTag])),
      config.denyNodes.length ? run(refsQuery(config.denyNodes)) : Promise.resolve(null),
      run(Q.maxUpdated),
    ]);

  return {
    tagEdges: tv.rows(tagEdges),
    extendsEdges: tv.rows(extendsEdges),
    parentEdges: tv.rows(parentEdges),
    linkEdges: tv.rows(linkEdges),
    allowTagNodes: tv.col0(allowTagNodes),
    denyTagNodes: tv.col0(denyTagNodes),
    workspaceRootNodes: tv.col0(workspaceRootNodes),
    refNodes: refNodes ? tv.col0(refNodes) : [],
    maxUpdated: tv.scalar(maxUpdated),
  };
}

/**
 * Pure computation of the scope set from already-fetched inputs.
 *
 * Precedence, first match wins (ADR-0004):
 *   1. explicitly denied         -> withheld
 *   2. explicitly allowed        -> exposed
 *   3. has a denied ancestor     -> withheld
 *   4. has an allowed ancestor   -> exposed
 *   5. otherwise                 -> withheld
 */
function compute(inputs, config) {
  const childrenOf = indexBy(inputs.parentEdges, 1, 0);
  const subtagsOf = indexBy(inputs.extendsEdges, 1, 0);

  // A tag's effective member set includes members of every tag extending it.
  const effectiveTags = (roots) => spread(new Set(roots), subtagsOf);
  // The workspace root is an allow seed in its own right, matched by *title* the
  // way writes.js matches it — not by tag. Read and write scoping have to agree
  // here or the CLI cannot resolve a write target it is allowed to write to:
  // `upsert block --target-id` reads the target first, and a redacted read
  // surfaces as `target-not-found` long before the write gate is consulted.
  // It is also simply what the agent needs — it must be able to read back what
  // it wrote. Nothing under this root is Ethan's own content by construction.
  const workspaceRoots = inputs.workspaceRootNodes || [];
  const allowTagSet = effectiveTags([...inputs.allowTagNodes, ...workspaceRoots]);
  const denyTagSet = effectiveTags(inputs.denyTagNodes);

  // Link nodes are excluded from tag matching, mirroring Logseq's own `tags`
  // rule, which carries `[(missing? $ ?b :block/link)]`.
  const linkTargets = new Map(inputs.linkEdges.map(([node, target]) => [node, target]));

  const explicitAllow = new Set();
  const explicitDeny = new Set();
  for (const [node, tag] of inputs.tagEdges) {
    if (linkTargets.has(node)) continue;
    if (denyTagSet.has(tag)) explicitDeny.add(node);
    if (allowTagSet.has(tag)) explicitAllow.add(node);
  }

  // The node-not-a-tag deny case, all four parts. Part 4 — descendants of
  // referring nodes — is where 397 of the 491 diary nodes actually live.
  for (const id of workspaceRoots) explicitAllow.add(id);

  for (const id of config.denyNodes) explicitDeny.add(id);
  for (const id of inputs.refNodes) explicitDeny.add(id);

  const allowClosure = spread(explicitAllow, childrenOf);
  const denyClosure = spread(explicitDeny, childrenOf);

  const scope = new Set();
  for (const node of allowClosure) {
    if (explicitDeny.has(node)) continue;              // rule 1
    if (explicitAllow.has(node)) { scope.add(node); continue; } // rule 2
    if (denyClosure.has(node)) continue;               // rule 3 beats rule 4
    scope.add(node);                                   // rule 4
  }

  // A link node is in scope only if its target is. Judging it by its own id
  // would expose borrowed content whose home is withheld.
  for (const [node, target] of linkTargets) {
    if (scope.has(node) && !scope.has(target)) scope.delete(node);
  }

  // Ancestor context (ADR-0004): an exposed node's ancestors are exposed too, so
  // the node is legible in the structure it lives in. But if *any* ancestor is
  // denied, the whole chain is dropped rather than truncated — a partial chain
  // invites reconstructing what was removed from what surrounds it.
  const parentOf = new Map(inputs.parentEdges.map(([child, parent]) => [child, parent]));
  const ancestorContext = new Set();
  const orphaned = new Set();
  for (const node of scope) {
    const chain = [];
    let cursor = parentOf.get(node);
    let denied = false;
    while (cursor !== undefined && !chain.includes(cursor)) {
      if (explicitDeny.has(cursor) || denyClosure.has(cursor)) { denied = true; break; }
      chain.push(cursor);
      cursor = parentOf.get(cursor);
    }
    if (denied) orphaned.add(node);
    else for (const a of chain) ancestorContext.add(a);
  }
  for (const a of ancestorContext) scope.add(a);

  return {
    scope,
    workspaceSeed: new Set(workspaceRoots),
    exposed: new Set([...scope].filter((n) => !ancestorContext.has(n) || allowClosure.has(n))),
    ancestorContext,
    orphaned,
    explicitAllow,
    explicitDeny,
    allowClosure,
    denyClosure,
    linkTargets,
    maxUpdated: inputs.maxUpdated,
  };
}

async function computeFor(baseUrl, graph, config) {
  const inputs = await fetchInputs(baseUrl, graph, config);
  return compute(inputs, config);
}

/** The cheap revalidation probe. Milliseconds; run it per request. */
async function currentMaxUpdated(baseUrl, graph) {
  return tv.scalar(await upstream.query(baseUrl, graph, edn.read(Q.maxUpdated), []));
}

module.exports = { compute, computeFor, fetchInputs, currentMaxUpdated, spread, indexBy, Q };

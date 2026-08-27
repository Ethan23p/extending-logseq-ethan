'use strict';

// Which nodes cross the boundary.
//
// The model is in docs/v0.2/MODEL.md and the decision in ADR-0007: a node is
// included if it is associated with a designated node, or inherits that from an
// ancestor; excluded if either of those holds for the exclusion set instead,
// which wins wherever both reach. Everything else is excluded by default.
//
// Everything here follows ADR-0006 — fetch flat relationships, close over them
// in JS. The recursive-rule equivalent takes ~2.6s per policy set; this takes
// ~64ms of closure over ~48k relationships. It also means we never depend on
// Logseq's shipped rules being appended for us, which the CLI does but a direct
// /v1/invoke caller has to do itself.
//
// The price is that `extends`, `parent` and `page` semantics are reimplemented
// here. test/parity.test.js asserts this agrees with Logseq's own rules; if that
// test fails, believe Logseq and fix this file.

const edn = require('./edn');
const tv = require('./tv');
const upstream = require('./upstream');

const Q = {
  // Association, as [origin, target] pairs. One attribute covers all three
  // association-bearing relationships: Logseq's outliner pipeline folds `tags`
  // targets and the `link` target into `:block/refs` before storage, so reading
  // refs alone reads tags and link too. ADR-0007.
  associationEdges: '[:find ?b ?t :where [?b :block/refs ?t]]',
  // Tag inheritance, as [specialisation, generalisation] pairs. The only
  // inheritance Logseq has.
  extendsEdges: '[:find ?c ?p :where [?c :logseq.property.class/extends ?p]]',
  // Containment, as [origin, target] pairs. Cardinality one, verified.
  parentEdges: '[:find ?c ?p :where [?c :block/parent ?p]]',
  // Residency. A one-step shortcut past the parent chain: 43,741 nodes sit more
  // than one parent step below the page they belong to and are still reached by
  // this in one hop, so ancestry alone would miss them.
  pageEdges: '[:find ?b ?p :where [?b :block/page ?p]]',
  // Link nodes and what they point at. These have no content of their own and
  // borrow their target's, so they are judged by the target.
  linkEdges: '[:find ?b ?t :where [?b :block/link ?t]]',
  // Nodes holding the tag role. Included as themselves so the agent can see the
  // vocabulary it is scoped by — Ethan's call, 2026-08-27. The role is stored in
  // :block/tags like any other association, pointing at the built-in Tag class.
  tagRoleNodes: '[:find ?b :where [?b :block/tags ?t] [?t :db/ident :logseq.class/Tag]]',
  // Change probe. Compared for inequality, not increase: deleting the node that
  // holds the maximum lowers it.
  maxUpdated: '[:find (max ?t) :where [?b :block/updated-at ?t]]',
};

function titleQuery(titles) {
  const lits = titles.map((t) => JSON.stringify(t)).join(' ');
  return `[:find ?t :where [?t :block/title ?title] [(contains? #{${lits}} ?title)]]`;
}

/** Transitive closure through an index, starting from seeds. */
function spread(seeds, index) {
  const out = new Set(seeds);
  const stack = [...seeds];
  while (stack.length) {
    const n = stack.pop();
    const next = index.get(n);
    if (!next) continue;
    for (const k of next) {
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

/** Merge index `b` into a copy of index `a`. */
function mergeIndexes(a, b) {
  const m = new Map();
  for (const [k, v] of a) m.set(k, [...v]);
  for (const [k, v] of b) {
    if (m.has(k)) m.get(k).push(...v);
    else m.set(k, [...v]);
  }
  return m;
}

/** Fetch every flat relationship the closure needs, in one batch. */
async function fetchInputs(baseUrl, graph, config) {
  const run = (q, inputs) => upstream.query(baseUrl, graph, edn.read(q), inputs);
  const [associationEdges, extendsEdges, parentEdges, pageEdges, linkEdges,
         tagRoleNodes, inclusionNodes, exclusionNodes, workspaceNodes, maxUpdated] =
    await Promise.all([
      run(Q.associationEdges), run(Q.extendsEdges), run(Q.parentEdges),
      run(Q.pageEdges), run(Q.linkEdges), run(Q.tagRoleNodes),
      run(titleQuery(config.inclusionTargets)),
      run(titleQuery(config.exclusionTargets)),
      run(titleQuery(config.workspaceTargets)),
      run(Q.maxUpdated),
    ]);

  return {
    associationEdges: tv.rows(associationEdges),
    extendsEdges: tv.rows(extendsEdges),
    parentEdges: tv.rows(parentEdges),
    pageEdges: tv.rows(pageEdges),
    linkEdges: tv.rows(linkEdges),
    tagRoleNodes: tv.col0(tagRoleNodes),
    inclusionNodes: tv.col0(inclusionNodes),
    exclusionNodes: tv.col0(exclusionNodes),
    workspaceNodes: tv.col0(workspaceNodes),
    maxUpdated: tv.scalar(maxUpdated),
  };
}

/**
 * Pure computation of the included set from already-fetched relationships.
 *
 * Precedence, first match wins (ADR-0007):
 *   1. associated with an exclusion target        -> excluded
 *   2. associated with an inclusion target        -> included
 *   3. an ancestor or page target excluded by 1   -> excluded
 *   4. an ancestor or page target included by 2   -> included
 *   5. otherwise                                  -> excluded
 */
function compute(inputs) {
  // Inheritance runs from generalisation to specialisation: association with a
  // tag that extends `creative` counts as association with `creative`.
  const specialisationsOf = indexBy(inputs.extendsEdges, 1, 0);
  const widen = (roots) => spread(new Set(roots), specialisationsOf);

  // Rules 3 and 4 reach through ancestry *or* residency, so the closure walks
  // both. `page` is not derivable from `parent` — it skips the intervening
  // chain, which is the whole reason it exists.
  const descendantsOf = indexBy(inputs.parentEdges, 1, 0);
  const residentsOf = indexBy(inputs.pageEdges, 1, 0);
  const downward = mergeIndexes(descendantsOf, residentsOf);

  // The workspace is an inclusion target in its own right, and this is forced,
  // not chosen: `upsert block --target-id` resolves its target with a *read*
  // before writing, so an excluded workspace makes every permitted write fail as
  // `target-not-found` before the write gate is ever consulted. ADR-0007.
  const inclusionSet = widen([...inputs.inclusionNodes, ...inputs.workspaceNodes]);
  const exclusionSet = widen(inputs.exclusionNodes);

  // A link node borrows its target's content, so it is judged by the target
  // rather than by its own associations. Mirrors Logseq's own rules, which carry
  // `[(missing? $ ?b :block/link)]`.
  const linkTargets = new Map(inputs.linkEdges.map(([node, target]) => [node, target]));

  const includedByAssociation = new Set();
  const excludedByAssociation = new Set();
  for (const [node, target] of inputs.associationEdges) {
    if (linkTargets.has(node)) continue;
    if (exclusionSet.has(target)) excludedByAssociation.add(node);
    if (inclusionSet.has(target)) includedByAssociation.add(node);
  }
  for (const id of inputs.workspaceNodes) includedByAssociation.add(id);

  const includedByAncestry = spread(includedByAssociation, downward);
  const excludedByAncestry = spread(excludedByAssociation, downward);

  const included = new Set();
  for (const node of includedByAncestry) {
    if (excludedByAssociation.has(node)) continue;                     // rule 1
    if (includedByAssociation.has(node)) { included.add(node); continue; } // rule 2
    if (excludedByAncestry.has(node)) continue;                        // rule 3 beats 4
    included.add(node);                                                // rule 4
  }

  // Tag-role nodes are included as themselves so `list tag` and `show` on a tag
  // work at all — without this the agent cannot see the vocabulary it is scoped
  // by, and an empty listing reads as "this graph has no tags". They seed
  // nothing: a tag's descendants are ordinary content and follow the ordinary
  // rules. Exclusion still outranks this, in both its forms.
  for (const node of inputs.tagRoleNodes) {
    if (excludedByAssociation.has(node) || excludedByAncestry.has(node)) continue;
    included.add(node);
  }

  // Applied last, and after the table: a link node crosses only if its target
  // does. Judging it any earlier would let it carry content whose home is
  // excluded.
  for (const [node, target] of linkTargets) {
    if (included.has(node) && !included.has(target)) included.delete(node);
  }

  return {
    included,
    workspaceSeed: new Set(inputs.workspaceNodes),
    includedByAssociation,
    excludedByAssociation,
    includedByAncestry,
    excludedByAncestry,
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

module.exports = {
  compute, computeFor, fetchInputs, currentMaxUpdated, spread, indexBy, mergeIndexes, Q,
};

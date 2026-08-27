'use strict';

// Dropping excluded nodes from a result.
//
// Two jobs, and they need different treatment:
//
//   * **Pull maps.** Any map carrying `:db/id` names a node. Unambiguous: check
//     membership, drop the whole map if excluded. Works anywhere in any result,
//     and is the only sound treatment for `thread-api/pull`, whose results the
//     server expands past our selector (ADR-0008).
//
//   * **Query result rows.** A row is a tuple of values, and a bare integer is
//     not self-describing — 142 could be a node id or a count. So we read the
//     `:find` clause of the *request* to learn what each column is.
//
// The second job cannot be done completely. Deciding which entity produced a
// value means statically analysing a query language we do not control — rules,
// or-join, function bindings — and every error in such an analyser leaks. So it
// does not try to be right; it tries to be conservative. **A column that cannot
// be proven safe drops its row.** Over-redaction is visible through the omission
// notice and costs Ethan one tag; a leak is silent. ADR-0008.
//
// This is half of a pair. On its own it withholds enough to be annoying; with
// clause injection constraining `q` before it runs, the rows arriving here are
// already the right ones and this is a backstop being asked to approve things it
// can mostly prove.

const transit = require('transit-js');
const tv = require('./tv');
const q = require('./query');

const { isKw, isVar, symbolNamed, listItems, sectionsOf, entitySources, provenanceOf } = q;

const DB_ID = 'db/id';
const DROP = Symbol('excluded');

// Aggregates collapse many nodes into one value. Their results are checked at
// runtime instead of statically: a number is a count or a sum and carries no
// content, while `(max ?title)` would hand back a string and is refused.
const AGGREGATES = new Set([
  'count', 'count-distinct', 'sum', 'avg', 'median', 'variance', 'stddev', 'max', 'min',
]);

// What a `:find` element is, and therefore how a row is judged.
const ENTITY = 'entity';     // a variable bound in entity position — check membership
const DERIVED = 'derived';   // a value whose entity is checked elsewhere in the same row
const PULL = 'pull';         // a pull expression — the map redactor handles it
const AGGREGATE = 'aggregate'; // safe if the value that arrives is a number
const SCOPED = 'scoped';     // derives from an entity the injector constrained
const UNPROVEN = 'unproven'; // anything else, including plain value variables

function classify(element, shape, projectedEntities, constrained) {
  if (isVar(element)) {
    const name = element.name();
    if (shape.analysis.entityVars.has(name)) return ENTITY;

    // A value column is safe exactly when every entity it derives from has been
    // checked. There are two ways that happens, and they are not equally strong.
    const provenance = provenanceOf(name, shape.analysis, shape.inputVars);
    if (provenance === null) return UNPROVEN;

    // Projected in this row: the row passes or is dropped as a whole, so a title
    // can never outlive the node it belongs to. Fully sound.
    if ([...provenance].every((e) => projectedEntities.has(e))) return DERIVED;

    // Constrained by the injector: the query could only ever have matched
    // included entities, so the value is theirs. Weaker, because the value could
    // itself be a *reference* to an excluded node — `[?b :block/parent ?p]`
    // derives ?p from a constrained ?b, but ?p is somebody else's id. So SCOPED
    // is checked again at runtime rather than trusted here.
    if ([...provenance].every((e) => projectedEntities.has(e) || constrained.has(e))) return SCOPED;

    return UNPROVEN;
  }
  const items = listItems(element) || (Array.isArray(element) ? element : null);
  if (items && items.length && transit.isSymbol(items[0])) {
    const head = items[0].name();
    if (head === 'pull') return PULL;
    if (AGGREGATES.has(head)) return AGGREGATE;
  }
  return UNPROVEN;
}

/**
 * Verdicts for every column of a find spec, resolved against each other.
 *
 * `constrained` names the variables the injector bound to the included set
 * before the query ran. Empty when injection did not apply, which returns this
 * to exactly the judgement it made on its own.
 */
function verdictsFor(shape, constrained = new Set()) {
  const projectedEntities = new Set();
  for (const element of shape.elements) {
    if (isVar(element) && shape.analysis.entityVars.has(element.name())) {
      projectedEntities.add(element.name());
    }
  }
  return shape.elements.map((e) => classify(e, shape, projectedEntities, constrained));
}

/**
 * The shape of the result, read from the find spec.
 *
 *   [:find ?a ?b]            -> tuples, one row per result
 *   [:find [?x ...]]         -> collection, a flat list of values
 *   [:find [(pull ?e …) ...]]-> collection, the shape every CLI search uses
 *   [:find [?a ?b]]          -> a single tuple; rare, and not worth special
 *                               casing, so it is treated as unknown and refused
 *
 * v0.1 analysed only the first of these and let the rest through unexamined.
 */
function shapeOf(queryForm) {
  const empty = {
    kind: 'unknown',
    elements: [],
    analysis: { entityVars: new Set(), boundFrom: new Map() },
    inputVars: new Set(),
  };
  const sections = sectionsOf(queryForm);
  if (!sections) return empty;

  const analysis = entitySources(sections.where);
  // `:in` variables are values the caller supplied, so they are nobody's
  // content. Without this, every query taking a search term would fail closed.
  const inputVars = new Set((sections.in || []).filter(isVar).map((v) => v.name()));
  const find = sections.find;
  const base = { analysis, inputVars };

  if (find.length === 1 && Array.isArray(find[0]) && find[0].length === 2) {
    const [head, tail] = find[0];
    if (symbolNamed(tail, '...')) return { kind: 'collection', elements: [head], ...base };
    if (symbolNamed(tail, '.')) return { kind: 'scalar', elements: [head], ...base };
  }
  if (find.some((f) => Array.isArray(f))) {
    // A tuple spec, or something this analyser has not seen. Either way it is
    // not one of the shapes above, so it is refused rather than guessed at.
    return { ...empty, ...base };
  }
  return { kind: 'tuples', elements: find, ...base };
}

/** Recursively drop pull maps whose `:db/id` is excluded. */
function redactValue(v, included, omissions) {
  if (v === null || v === undefined) return v;

  if (Array.isArray(v)) {
    const out = [];
    for (const item of v) {
      const r = redactValue(item, included, omissions);
      if (r !== DROP) out.push(r);
    }
    return out;
  }

  if (typeof v !== 'object') return v;

  if (transit.isMap(v)) {
    let id;
    let looksLikeNode = false;
    v.forEach((val, key) => {
      if (isKw(key, DB_ID)) id = val;
      else if (transit.isKeyword(key) && tv.kwName(key).startsWith('block/')) looksLikeNode = true;
    });
    if (typeof id === 'number') {
      if (!included.has(id)) { omissions.nodes += 1; return DROP; }
    } else if (looksLikeNode) {
      // A node-shaped map with no `:db/id` cannot be checked, so it goes. v0.1
      // let these through, which made the backstop depend on the caller having
      // asked for the one attribute that makes checking possible.
      omissions.nodes += 1;
      return DROP;
    }
    const out = transit.map();
    v.forEach((val, key) => {
      const r = redactValue(val, included, omissions);
      if (r === DROP) return;
      out.set(key, r);
    });
    return out;
  }

  if (transit.isSet(v)) {
    const items = [];
    v.forEach((item) => {
      const r = redactValue(item, included, omissions);
      if (r !== DROP) items.push(r);
    });
    return transit.set(items);
  }

  if (transit.isList(v)) {
    const items = [];
    for (const item of v.rep) {
      const r = redactValue(item, included, omissions);
      if (r !== DROP) items.push(r);
    }
    return transit.list(items);
  }

  return v;
}

/**
 * Judge one value against what the find spec says it is.
 *
 * Returns the value to keep, or DROP. Never returns DROP for a value it has
 * proven safe, and never returns a value it has not.
 */
function judge(value, verdict, included, omissions) {
  switch (verdict) {
    case ENTITY:
      if (typeof value !== 'number') return DROP;
      return included.has(value) ? value : DROP;
    case PULL:
      return redactValue(value, included, omissions);
    case DERIVED:
      // Safe by construction: the entity this came from is an ENTITY column in
      // the same row, so the row is dropped whole if that node is excluded.
      return value;
    case SCOPED:
      // The query was constrained, so this value belongs to an included node —
      // but a number here might be a *reference* to an excluded one, which the
      // constraint on its owner says nothing about. Numbers must therefore pass
      // the membership check on their own; anything else is content, and its
      // owner has already been vetted. A numeric attribute value (a timestamp,
      // say) fails this and is dropped — over-redaction, and visible as one.
      if (typeof value !== 'number') return value;
      return included.has(value) ? value : DROP;
    case AGGREGATE:
      // A count or a sum carries no content. `(max ?title)` does, and is not a
      // number, so it lands here and goes.
      return typeof value === 'number' ? value : DROP;
    default:
      return DROP;
  }
}

/**
 * Redact a `thread-api/q` result.
 *
 * `queryForm` is the decoded request, read only to learn what the columns are —
 * the *original* one, not the injected rewrite, since the caller's find spec is
 * what describes the rows. Without it, or with a shape this does not recognise,
 * nothing survives.
 *
 * `constrained` is what the injector bound before the query ran. It only ever
 * loosens: with it empty this behaves exactly as it did before injection existed.
 */
function redactQueryResult(result, queryForm, included, constrained = new Set()) {
  const omissions = { rows: 0, nodes: 0 };
  const shape = shapeOf(queryForm);
  const verdicts = verdictsFor(shape, constrained);

  // One item of a collection or scalar result.
  const keepItem = (item) => {
    const kept = judge(item, verdicts[0], included, omissions);
    if (kept === DROP) { omissions.rows += 1; return DROP; }
    return kept;
  };

  // One row of a tuple result.
  const keepRow = (row) => {
    if (!Array.isArray(row)) { omissions.rows += 1; return DROP; }
    const out = [];
    for (let i = 0; i < row.length; i += 1) {
      // A row wider than the find spec is a shape we did not predict.
      if (i >= verdicts.length) { omissions.rows += 1; return DROP; }
      const kept = judge(row[i], verdicts[i], included, omissions);
      if (kept === DROP) { omissions.rows += 1; return DROP; }
      out.push(kept);
    }
    return out;
  };

  const decide = shape.kind === 'tuples' ? keepRow : keepItem;

  const filter = (items, rebuild) => {
    if (shape.kind === 'unknown') {
      omissions.rows += items.length;
      return rebuild([]);
    }
    const kept = [];
    for (const item of items) {
      const r = decide(item);
      // The bug this replaces: v0.1 pushed DROP itself into the result, and the
      // transit writer then threw "Cannot write Symbol" — so any search touching
      // one excluded node failed the whole call with a 500.
      if (r === DROP) continue;
      kept.push(r);
    }
    return rebuild(kept);
  };

  if (transit.isSet(result)) {
    const items = [];
    result.forEach((x) => items.push(x));
    return { result: filter(items, (kept) => transit.set(kept)), omissions };
  }
  if (transit.isList(result)) {
    return { result: filter(result.rep, (kept) => transit.list(kept)), omissions };
  }
  if (Array.isArray(result)) {
    return { result: filter(result, (kept) => kept), omissions };
  }

  // A scalar find spec returns a bare value rather than a container.
  if (shape.kind === 'scalar') {
    const kept = keepItem(result);
    return { result: kept === DROP ? null : kept, omissions };
  }
  const r = redactValue(result, included, omissions);
  return { result: r === DROP ? null : r, omissions };
}

/**
 * Redact any other admitted method's result: pull maps only, no find spec to
 * read. This is the whole mechanism for `pull` and the `cli-list-*` family, not
 * a fallback — none of them carries a query to constrain.
 */
function redactGeneric(result, included) {
  const omissions = { rows: 0, nodes: 0 };
  const r = redactValue(result, included, omissions);
  return { result: r === DROP ? null : r, omissions };
}

module.exports = {
  shapeOf, classify, verdictsFor, entitySources, provenanceOf,
  redactQueryResult, redactGeneric,
  DROP, ENTITY, DERIVED, PULL, AGGREGATE, SCOPED, UNPROVEN,
};

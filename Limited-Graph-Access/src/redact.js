'use strict';

// Dropping withheld nodes from a result.
//
// This is the primary mechanism, not a backstop — half the read surface accepts
// no query to constrain, and even inside `q` a `pull` walks outward past
// whatever `:where` bound. See VIABILITY §3.
//
// Two things get redacted, and they need different treatment:
//
//   * **Pull maps.** Any map carrying `:db/id` is a node. Unambiguous: check
//     membership, drop the whole map if withheld. Works anywhere in any result.
//
//   * **Query result rows.** A row is a tuple of values and a bare integer is
//     not self-describing — 142 could be a node id or a count. So we read the
//     `:find` clause of the *request* to learn which columns hold entity ids,
//     and only test those. Getting this analysis wrong over-redacts (visible,
//     and reported) rather than leaking.

const transit = require('transit-js');
const tv = require('./tv');

const DB_ID = 'db/id';

function isKw(v, name) {
  return transit.isKeyword(v) && tv.kwName(v) === name;
}
function isVar(v) {
  return transit.isSymbol(v) && v.name().startsWith('?');
}
function listItems(v) {
  return transit.isList(v) ? v.rep : null;
}

/**
 * Work out which `:find` columns hold entity ids.
 *
 * A variable counts as an entity variable when it appears in entity position of
 * a data pattern (`[?e :attr ?v]`) or as an argument to a rule invocation
 * (`(tags ?b [...])`). Predicate forms (`[(contains? #{…} ?title)]`) are skipped
 * — their arguments are values, not entities.
 *
 * Returns an array of booleans, one per `:find` column, plus the entity-var set.
 */
function analyseFind(queryForm) {
  if (!Array.isArray(queryForm)) return { columns: [], entityVars: new Set(), parsed: false };

  const sections = {};
  let current = null;
  for (const item of queryForm) {
    if (transit.isKeyword(item)) { current = item.name(); sections[current] = []; continue; }
    if (current) sections[current].push(item);
  }
  if (!sections.find) return { columns: [], entityVars: new Set(), parsed: false };

  const entityVars = new Set();
  for (const clause of sections.where || []) {
    if (Array.isArray(clause)) {
      // Data pattern [?e :attr ?v] — but not a predicate [(pred ...)].
      if (clause.length >= 2 && isVar(clause[0]) && transit.isKeyword(clause[1])) {
        entityVars.add(clause[0].name());
      }
      continue;
    }
    const items = listItems(clause);
    if (items && items.length && transit.isSymbol(items[0])) {
      // Rule invocation (tags ?b [...]) / (parent ?a ?b) / (or-join [?b] ...).
      for (const arg of items.slice(1)) if (isVar(arg)) entityVars.add(arg.name());
      // or-join and friends nest further clauses; recurse one level.
      for (const arg of items.slice(1)) {
        if (Array.isArray(arg)) for (const a of arg) if (isVar(a)) entityVars.add(a.name());
      }
    }
  }

  const columns = sections.find.map((f) => {
    if (isVar(f)) return entityVars.has(f.name());
    return false; // aggregates and pull expressions are not bare ids
  });

  return { columns, entityVars, parsed: true };
}

/** Recursively drop pull maps whose `:db/id` is out of scope. */
function redactValue(v, scope, stats) {
  if (v === null || v === undefined) return v;

  if (Array.isArray(v)) {
    const out = [];
    for (const item of v) {
      const r = redactValue(item, scope, stats);
      if (r !== DROP) out.push(r);
    }
    return out;
  }

  if (typeof v !== 'object') return v;

  if (transit.isMap(v)) {
    let id;
    v.forEach((val, key) => { if (isKw(key, DB_ID)) id = val; });
    if (typeof id === 'number' && !scope.has(id)) { stats.nodes += 1; return DROP; }
    const out = transit.map();
    let dropped = false;
    v.forEach((val, key) => {
      const r = redactValue(val, scope, stats);
      if (r === DROP) { dropped = true; return; }
      out.set(key, r);
    });
    void dropped;
    return out;
  }

  if (transit.isSet(v)) {
    const items = [];
    v.forEach((item) => {
      const r = redactValue(item, scope, stats);
      if (r !== DROP) items.push(r);
    });
    return transit.set(items);
  }

  if (transit.isList(v)) {
    const items = [];
    for (const item of v.rep) {
      const r = redactValue(item, scope, stats);
      if (r !== DROP) items.push(r);
    }
    return transit.list(items);
  }

  return v;
}

const DROP = Symbol('withheld');

/**
 * Redact a `thread-api/q` result against the scope set.
 *
 * `queryForm` is the decoded request query, used only to decide which columns
 * are entity ids. Without it (or when it will not parse) every integer column is
 * treated as an id, which over-redacts rather than leaking.
 */
function redactQueryResult(result, queryForm, scope) {
  const stats = { rows: 0, nodes: 0 };
  const { columns, parsed } = analyseFind(queryForm);

  const keepRow = (row) => {
    if (!Array.isArray(row)) return true;
    for (let i = 0; i < row.length; i += 1) {
      const isIdColumn = parsed ? columns[i] : typeof row[i] === 'number';
      if (isIdColumn && typeof row[i] === 'number' && !scope.has(row[i])) return false;
    }
    return true;
  };

  const filterRows = (items, rebuild) => {
    const kept = [];
    for (const row of items) {
      if (!keepRow(row)) { stats.rows += 1; continue; }
      const redactedRow = redactValue(row, scope, stats);
      // A row whose every cell was withheld carries nothing. Returning `[]` would
      // read as "this exists but is empty" rather than "this was withheld".
      if (Array.isArray(row) && row.length > 0
          && Array.isArray(redactedRow) && redactedRow.length === 0) {
        stats.rows += 1;
        continue;
      }
      kept.push(redactedRow);
    }
    return rebuild(kept);
  };

  if (transit.isSet(result)) {
    const items = [];
    result.forEach((x) => items.push(x));
    return { result: filterRows(items, (kept) => transit.set(kept)), stats };
  }
  if (transit.isList(result)) {
    return { result: filterRows(result.rep, (kept) => transit.list(kept)), stats };
  }
  if (Array.isArray(result)) {
    return { result: filterRows(result, (kept) => kept), stats };
  }
  const r = redactValue(result, scope, stats);
  return { result: r === DROP ? null : r, stats };
}

/** Redact any other method's result: pull maps only, no row analysis available. */
function redactGeneric(result, scope) {
  const stats = { rows: 0, nodes: 0 };
  const r = redactValue(result, scope, stats);
  return { result: r === DROP ? null : r, stats };
}

module.exports = { analyseFind, redactQueryResult, redactGeneric, DROP };

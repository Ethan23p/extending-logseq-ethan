'use strict';

// Pattern 1: constrain the query before it runs.
//
// The redactor filters rows on the way back, which is sound but blunt — it can
// only drop what it cannot vouch for, and there are results it can never mend.
// An aggregate is the clearest: `[:find (count ?b) …]` collapses the whole graph
// into one number, and by the time that number exists there is no row to drop.
// Post-filtering answered "how many notes are there?" with 50,297 against an
// included set of 334 — a wrong answer to an ordinary question, before it is
// anything about disclosure. RADAR §14, ADR-0008.
//
// The mechanism is a **collection binding**, not a spliced-in predicate:
//
//   [:find ?b ?t :where [?b :block/title ?t]]
//   [:find ?b ?t :in $ [?b ...] :where [?b :block/title ?t]]   + inputs [[…ids]]
//
// `[?b ...]` binds ?b to each element of a supplied collection, so the engine
// unifies against the included set instead of filtering after the fact. Nothing
// is built by string concatenation and no clause is invented: the query keeps its
// own shape and gains one binding. Ethan asked for this specifically, and it is
// also the only version that survives contact with `or`/`not` — a predicate
// spliced into the wrong branch changes a query's meaning, while a binding on the
// variable itself cannot.
//
// Injection never *widens* what comes back, so a query this cannot understand is
// forwarded unconstrained and left to the redactor. Failing to inject is a
// performance and completeness loss, not a safety one.

const transit = require('transit-js');
const q = require('./query');

const ELLIPSIS = transit.symbol('...');

/**
 * Constrain every entity variable in a query to the included set.
 *
 * Returns `{ ok, queryForm, extraInputs, constrained }`. When `ok` is false the
 * caller forwards the original query untouched; `constrained` is then empty and
 * the redactor judges the result exactly as it did before.
 */
function constrain(queryForm, included) {
  const nothing = { ok: false, queryForm, extraInputs: [], constrained: new Set() };

  const sections = q.sectionsOf(queryForm);
  if (!sections || !sections.where) return nothing;

  const { entityVars } = q.entitySources(sections.where);
  const inputVars = q.inputVarsOf(sections);

  // A variable the caller already binds through `:in` is theirs, not ours: it
  // arrives as a constant and re-binding it would change what the query means.
  const targets = [...entityVars].filter((v) => !inputVars.has(v)).sort();
  if (!targets.length) return nothing;

  const ids = [...included];
  // `entityVars` holds names as written, `?b` included, so these go straight back.
  const bindings = targets.map((name) => [transit.symbol(name), ELLIPSIS]);
  const rebuilt = withInBindings(queryForm, bindings);
  if (!rebuilt) return nothing;

  return {
    ok: true,
    queryForm: rebuilt,
    extraInputs: targets.map(() => ids),
    constrained: new Set(targets),
  };
}

/**
 * Rebuild a query form with extra bindings appended to its `:in` section.
 *
 * Appended at the end, and the matching inputs are appended at the end of the
 * argument list, so the two stay aligned however many the caller already had —
 * including `%` for rules, which must keep its position.
 *
 * A query with no `:in` gets one inserted before `:where`, carrying `$` first:
 * omitting `:in` means an implicit `[$]`, so the database has to be named again
 * once anything else is bound.
 */
function withInBindings(queryForm, bindings) {
  const out = [];
  let sawIn = false;
  let placed = false;

  for (const item of queryForm) {
    // A new section begins: if we are leaving `:in`, our bindings go at its end.
    if (transit.isKeyword(item)) {
      if (sawIn && !placed) { out.push(...bindings); placed = true; }
      // No `:in` of its own — introduce one immediately before `:where`.
      if (q.isKw(item, 'where') && !sawIn && !placed) {
        out.push(transit.keyword('in'), transit.symbol('$'), ...bindings);
        placed = true;
      }
      if (q.isKw(item, 'in')) sawIn = true;
    }
    out.push(item);
  }
  if (!placed) {
    // `:in` was the final section, or there was no `:where` at all. The first is
    // fine to append to; the second is not a query we understand.
    if (!sawIn) return null;
    out.push(...bindings);
  }
  return out;
}

module.exports = { constrain, withInBindings };

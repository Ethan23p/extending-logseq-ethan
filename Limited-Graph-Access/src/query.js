'use strict';

// Reading a Datalog query form.
//
// Both halves of the boundary need to understand the same query: the injector
// constrains it before it runs, the redactor judges the rows that come back.
// They must agree about what a variable *is* — a disagreement is a leak or a
// blank result — so the analysis lives here once and neither owns it.
//
// Nothing here mutates anything or talks to a graph. It reads decoded transit.

const transit = require('transit-js');
const tv = require('./tv');

function isKw(v, name) {
  return transit.isKeyword(v) && tv.kwName(v) === name;
}
function isVar(v) {
  return transit.isSymbol(v) && v.name().startsWith('?');
}
function symbolNamed(v, name) {
  return transit.isSymbol(v) && v.name() === name;
}
function listItems(v) {
  return transit.isList(v) ? v.rep : null;
}

/** Split a query form into its `:find` / `:where` / `:in` sections. */
function sectionsOf(queryForm) {
  if (!Array.isArray(queryForm)) return null;
  const sections = {};
  let current = null;
  for (const item of queryForm) {
    if (transit.isKeyword(item)) { current = item.name(); sections[current] = []; continue; }
    if (current) sections[current].push(item);
  }
  return sections.find ? sections : null;
}

/**
 * Where each variable came from.
 *
 * Two things are tracked. `entityVars` — variables appearing in entity position
 * of a data pattern, or as arguments to a rule invocation. And `boundFrom` — for
 * a value variable, the variables it was bound from: `[?e :block/title ?t]`
 * makes `?t` depend on `?e`, and `[(lower-case ?t) ?lower]` makes `?lower`
 * depend on `?t`.
 *
 * The dependency half is what lets a value column be *proven* rather than
 * assumed. A title is safe to return exactly when the node it belongs to has
 * been checked — either because it is in the row, or because the injector
 * constrained it before the query ran.
 */
function entitySources(whereClauses) {
  const entityVars = new Set();
  const boundFrom = new Map();
  const dependsOn = (v, dep) => {
    if (!boundFrom.has(v)) boundFrom.set(v, new Set());
    boundFrom.get(v).add(dep);
  };

  const visit = (clauses) => {
    for (const clause of clauses || []) {
      if (Array.isArray(clause)) {
        // Data pattern [?e :attr ?v].
        if (clause.length >= 2 && isVar(clause[0]) && transit.isKeyword(clause[1])) {
          entityVars.add(clause[0].name());
          if (clause.length >= 3 && isVar(clause[2])) {
            dependsOn(clause[2].name(), clause[0].name());
          }
          continue;
        }
        // Binding form [(f ?a ?b) ?out] — the head is a list, not a variable.
        const head = listItems(clause[0]);
        if (head && clause.length >= 2 && isVar(clause[1])) {
          for (const arg of head.slice(1)) {
            if (isVar(arg)) dependsOn(clause[1].name(), arg.name());
          }
        }
        continue;
      }
      const items = listItems(clause);
      if (items && items.length && transit.isSymbol(items[0])) {
        // Rule invocation: (tags ?b [...]), (parent ?a ?b), (or-join [?b] ...).
        // What a rule binds is opaque to us, so its variables are treated as
        // entities — the same assumption v0.1 made, and the one that makes
        // `(tags ?b ["creative"])` usable at all.
        for (const arg of items.slice(1)) {
          if (isVar(arg)) entityVars.add(arg.name());
          else if (Array.isArray(arg)) {
            for (const a of arg) if (isVar(a)) entityVars.add(a.name());
            visit(arg.filter((a) => Array.isArray(a) || transit.isList(a)));
          } else if (transit.isList(arg)) visit([arg]);
        }
      }
    }
  };
  visit(whereClauses);
  return { entityVars, boundFrom };
}

/**
 * The entity variables a value ultimately derives from, or `null` if that cannot
 * be established.
 *
 * `null` is the answer that matters: it means the value's provenance is unknown,
 * so the row goes. An empty set means the value came from a query input — a
 * constant the caller supplied — and is nobody's content.
 */
function provenanceOf(name, analysis, inputVars, seen = new Set()) {
  if (analysis.entityVars.has(name)) return new Set([name]);
  if (inputVars.has(name)) return new Set();
  if (seen.has(name)) return new Set();
  seen.add(name);

  const deps = analysis.boundFrom.get(name);
  if (!deps) return null;

  const out = new Set();
  for (const dep of deps) {
    const resolved = provenanceOf(dep, analysis, inputVars, seen);
    if (resolved === null) return null;
    for (const e of resolved) out.add(e);
  }
  return out;
}

/** The variables bound by `:in`, which are caller-supplied and not ours to judge. */
function inputVarsOf(sections) {
  return new Set((sections.in || []).filter(isVar).map((v) => v.name()));
}

module.exports = {
  isKw, isVar, symbolNamed, listItems,
  sectionsOf, entitySources, provenanceOf, inputVarsOf,
};

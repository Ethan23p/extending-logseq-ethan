'use strict';

// Transit values arrive as library objects — sets, lists, keywords, symbols —
// rather than plain JS. These helpers flatten them so the rest of the code can
// work in ordinary arrays and strings.

const transit = require('transit-js');

/**
 * Full name of a keyword, namespace included.
 *
 * transit-js splits these: `.name()` on :db/id returns 'id', not 'db/id'. Every
 * attribute in Logseq is namespaced, so using `.name()` alone silently compares
 * the wrong string.
 */
function kwName(k) {
  const ns = k.namespace && k.namespace();
  return ns ? ns + '/' + k.name() : k.name();
}

/** Recursively convert a decoded transit value into plain JS. */
function plain(v) {
  if (v === null || v === undefined) return v;
  if (Array.isArray(v)) return v.map(plain);
  if (typeof v !== 'object') return v;

  if (transit.isKeyword(v)) return ':' + kwName(v);
  if (transit.isSymbol(v)) return v.name ? v.name() : String(v);

  // UUIDs carry no `rep` and are not maps, so without this they fall through to
  // the identity branch and surface as their internal 64-bit halves — which is
  // what `apply-outliner-ops` targets are made of. Found while capturing real
  // write payloads, 2026-08-27.
  if (transit.isUUID(v)) return v.toString();

  // Sets expose their contents via forEach; lists arrive as tagged values
  // carrying a plain array in `rep`. They are not interchangeable.
  if (transit.isSet(v)) {
    const out = [];
    v.forEach((x) => out.push(plain(x)));
    return out;
  }
  if (transit.isList(v)) return plain(v.rep);
  if (transit.isMap(v)) {
    const out = {};
    v.forEach((val, key) => { out[plain(key)] = plain(val); });
    return out;
  }
  if (v.rep !== undefined) return plain(v.rep);
  return v;
}

/**
 * Query results come back as a set (or list) of tuples. Normalise to an array of
 * arrays so callers can destructure without caring which container was used.
 */
function rows(result) {
  const p = plain(result);
  if (p === null || p === undefined) return [];
  if (!Array.isArray(p)) return [];
  return p.map((r) => (Array.isArray(r) ? r : [r]));
}

/** First column of every row. */
function col0(result) {
  return rows(result).map((r) => r[0]);
}

/** Single scalar out of an aggregate query like `[:find (count ?b)]`. */
function scalar(result) {
  const r = rows(result);
  return r.length ? r[0][0] : undefined;
}

module.exports = { plain, rows, col0, scalar, kwName };

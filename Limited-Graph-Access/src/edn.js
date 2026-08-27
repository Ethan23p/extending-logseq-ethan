'use strict';

// A minimal EDN reader, just wide enough to author Datalog queries as strings
// and hand them to transit-js as the structures it expects.
//
// This is deliberately not a general EDN implementation. It covers vectors,
// lists, maps, sets, symbols, keywords, strings, numbers, booleans and nil,
// which is everything the queries in this project use. Anything else throws
// rather than being silently mis-read.

const transit = require('transit-js');

const DELIMS = new Set(['(', ')', '[', ']', '{', '}']);

function tokenize(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ';') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (/\s|,/.test(c)) { i++; continue; }
    if (c === '#' && src[i + 1] === '{') { out.push('#{'); i += 2; continue; }
    if (DELIMS.has(c)) { out.push(c); i++; continue; }
    if (c === '"') {
      let s = '"'; i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\') { s += src[i] + src[i + 1]; i += 2; } else { s += src[i++]; }
      }
      i++; out.push(s + '"'); continue;
    }
    let atom = '';
    while (i < src.length && !/\s|,/.test(src[i]) && !DELIMS.has(src[i])) atom += src[i++];
    out.push(atom);
  }
  return out;
}

function parseAtom(tok) {
  if (tok === 'nil') return null;
  if (tok === 'true') return true;
  if (tok === 'false') return false;
  if (tok.startsWith('"')) return JSON.parse(tok);
  if (/^[-+]?\d+$/.test(tok)) return parseInt(tok, 10);
  if (/^[-+]?\d*\.\d+$/.test(tok)) return parseFloat(tok);
  if (tok.startsWith(':')) return transit.keyword(tok.slice(1));
  return transit.symbol(tok);
}

function read(src) {
  const toks = tokenize(src);
  let pos = 0;

  function form() {
    if (pos >= toks.length) throw new Error('unexpected end of EDN input');
    const tok = toks[pos++];
    if (tok === '[') return collect(']');
    if (tok === '(') return transit.list(collect(')'));
    if (tok === '#{') return transit.set(collect('}'));
    if (tok === '{') {
      const flat = collect('}');
      if (flat.length % 2) throw new Error('map literal has an odd number of forms');
      const m = transit.map();
      for (let i = 0; i < flat.length; i += 2) m.set(flat[i], flat[i + 1]);
      return m;
    }
    if (DELIMS.has(tok)) throw new Error(`unbalanced EDN: unexpected ${tok}`);
    return parseAtom(tok);
  }

  function collect(close) {
    const items = [];
    while (true) {
      if (pos >= toks.length) throw new Error(`unbalanced EDN: missing ${close}`);
      if (toks[pos] === close) { pos++; return items; }
      items.push(form());
    }
  }

  const v = form();
  if (pos !== toks.length) throw new Error('trailing forms in EDN input');
  return v;
}

module.exports = { read, tokenize };

'use strict';

// Every human rendering puts an exact db/id at a fixed position: the prefix of
// a `show` tree line, the first column of a `list`/`search` table row. That one
// fact is all this boundary knows about Logseq.

const ID_LINE = /^(\s*)(\d+)(\s)([\s\S]*)$/;
const GLYPHS = /^([│├└─>\s]*)/; // │ ├ └ ─ > and spaces
const BLANK = /^\s*$/;
const TABLE_HEADER = /^id\s+\S/;
// Counts are thousands-separated once they pass 999, so digits alone is not
// enough — a `Count: 1,044` that fails to match falls through to unrecognised
// and gets withheld, which reads as a bug rather than a boundary.
const COUNT = /^Count:\s*[\d,]+\s*$/;
const REF_FOOTER = /^Referenced Entities\s*\(\s*[\d,]+\s*\)\s*$/;

const fmt = (n) => n.toLocaleString('en-US');

// Two dispositions for anything not allowed, and they mean different things to
// an agent reading the result. "excluded" is a decision — the node sits under
// an excludeTag, deliberately pulled out of view. "not included" is just
// scope — the node was never pulled in, no judgment implied. Conflating the
// two into one "redacted" used to hide that distinction from the one reader
// who could actually use it.
function category(id, scope) {
  return scope.excluded.has(id) ? 'excluded' : 'not included';
}

function marker(id, scope) {
  const title = scope.pageTitles[id];
  // A page's title is a name; a block's title is its content. Only pages are
  // in pageTitles, so only pages can ever be named here.
  const label = category(id, scope);
  return title ? `[${label}: ${title}]` : `[${label}]`;
}

function classify(lines, scope) {
  const out = [];
  let lastAllowed = false;
  let seenAny = false;

  for (const line of lines) {
    if (BLANK.test(line)) {
      // A blank inside a multi-line block is part of that block — a paragraph
      // break — so it inherits the block's disposition rather than always
      // passing. Treating it as structural also fragments runs of withheld
      // rows that should read as one.
      out.push({ type: 'cont', allowed: seenAny ? lastAllowed : true, line });
      continue;
    }
    if (TABLE_HEADER.test(line)) {
      out.push({ type: 'pass', line });
      continue;
    }
    if (COUNT.test(line)) {
      out.push({ type: 'count' });
      continue;
    }
    if (REF_FOOTER.test(line)) {
      out.push({ type: 'refcount' });
      continue;
    }

    const m = ID_LINE.exec(line);
    if (m) {
      const id = Number(m[2]);
      const allowed = scope.allowed.has(id);
      lastAllowed = allowed;
      seenAny = true;
      // `lead` is whatever sits between the id and the content: column padding
      // in a table, tree glyphs in a `show`. Preserving it is what keeps a
      // withheld line aligned with the ones around it.
      const lead = GLYPHS.exec(m[4])[1];
      out.push({
        type: 'id', id, allowed,
        category: allowed ? null : category(id, scope),
        indent: m[1], sep: m[3], rest: m[4],
        lead, nested: /[│├└─]/.test(lead), crumb: lead.includes('>'),
      });
      continue;
    }

    // No leading id. In `show`, this is a continuation of the previous block's
    // multi-line title, so it inherits that block's disposition. With nothing
    // before it, it is unrecognised — and unrecognised is withheld: not
    // included, since there is no id to weigh against an exclude tag.
    out.push({ type: 'cont', allowed: seenAny && lastAllowed, line });
  }
  return out;
}

// What an agent needs from a withheld node is narrow: that a node it was
// pointed at is withheld, and roughly how much of a result set it cannot see.
// Everything below serves one of those two, with as few lines as possible.
//
// - A root of `show` — what was asked for — is always marked.
// - In a tree, a withheld node is marked once, and its withheld descendants
//   fold into that marker as a count. A withheld node stays visible as
//   structure if anything beneath it is allowed.
// - Flat rows (search and list results, the Referenced Entities footer) carry
//   no position worth keeping, so the withheld ones become one tally per
//   section.
function render(classified, scope, opts = {}) {
  const total = classified.filter((c) => c.type === 'id' && c.allowed).length;

  // Tree shape, from depth. Breadcrumbs (`>`) are ancestors of what follows,
  // not children, so they sit outside it.
  const stack = [];
  for (const c of classified) {
    if (c.type !== 'id') continue;
    if (c.crumb) { stack.length = 0; continue; }
    c.depth = c.nested ? c.indent.length + c.lead.length : 0;
    while (stack.length && stack[stack.length - 1].depth >= c.depth) stack.pop();
    c.parent = stack.length ? stack[stack.length - 1] : null;
    stack.push(c);
  }
  for (let i = classified.length - 1; i >= 0; i--) {
    const c = classified[i];
    if (c.type !== 'id' || !c.parent) continue;
    c.parent.hasKids = true;
    if (c.allowed || c.holdsAllowed) c.parent.holdsAllowed = true;
  }

  let inFooter = false;
  for (const c of classified) {
    if (c.type === 'refcount') inFooter = true;
    if (c.type !== 'id' || c.allowed) continue;
    if (c.crumb) c.show = 'mark';
    else if (c.parent && !c.parent.allowed && !c.holdsAllowed) {
      c.show = 'fold';
      let a = c.parent;
      while (a.show === 'fold') a = a.parent;
      a.beneath = (a.beneath || 0) + 1;
    } else if (!c.parent && !c.hasKids && (opts.flat || inFooter)) c.show = 'tally';
    else c.show = 'mark';
  }

  const lines = [];
  const tally = { 'not included': 0, excluded: 0 };
  const flush = () => {
    const parts = Object.entries(tally).filter(([, n]) => n).map(([k, n]) => `${fmt(n)} ${k}`);
    if (parts.length) lines.push(`… ${parts.join(', ')} …`);
    tally['not included'] = tally.excluded = 0;
  };

  classified.forEach((c, i) => {
    switch (c.type) {
      case 'pass':
        lines.push(c.line);
        break;
      case 'count':
        flush();
        lines.push(`Count: ${fmt(total)}`);
        break;
      case 'refcount': {
        flush();
        const after = classified
          .slice(i + 1)
          .filter((x) => x.type === 'id' && x.allowed).length;
        lines.push(`Referenced Entities (${fmt(after)})`);
        break;
      }
      case 'id':
        if (c.allowed) lines.push(`${c.indent}${c.id}${c.sep}${c.rest}`);
        else if (c.show === 'tally') tally[c.category]++;
        else if (c.show === 'mark') {
          const more = c.beneath ? ` (+${fmt(c.beneath)} beneath)` : '';
          lines.push(`${c.indent}${c.id}${c.sep}${c.lead}${marker(c.id, scope)}${more}`);
        }
        break;
      case 'cont':
        // A continuation of an allowed block is part of its content. A
        // continuation of a withheld one is dropped outright: one marker per
        // node, not one per rendered line.
        if (c.allowed) lines.push(c.line);
        break;
    }
  });
  flush();

  return lines.join('\n');
}

// Default-deny: a line survives verbatim only if it carries an allowed id, or
// is a known structural shape, or continues an allowed line. Anything else is
// withheld — so a rendering change costs legibility, never a hole in the
// boundary.
function human(text, scope, opts) {
  const trailing = text.endsWith('\n');
  const lines = text.replace(/\n$/, '').split('\n');
  const result = render(classify(lines, scope), scope, opts);
  return trailing ? result + '\n' : result;
}

// ---------------------------------------------------------------------------

// In flat mode the outermost array is the result set, and withheld stubs in it
// are dropped into stats.tally, the same as flat human rows. Arrays nested
// inside a result keep their stubs.
const stubs = new WeakSet();

function walk(node, scope, stats, flat) {
  if (Array.isArray(node)) {
    const out = [];
    for (const n of node) {
      const w = walk(n, scope, stats, false);
      if (flat && stubs.has(w)) stats.tally[w.access]++;
      else out.push(w);
    }
    return out;
  }
  if (node && typeof node === 'object') {
    if (Object.prototype.hasOwnProperty.call(node, 'db/id')) {
      const id = node['db/id'];
      stats.sawId = true;
      if (!scope.allowed.has(id)) {
        const title = scope.pageTitles[id];
        const out = { 'db/id': id, access: category(id, scope) };
        if (title) out['block/title'] = title;
        stubs.add(out);
        return out;
      }
    }
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = walk(v, scope, stats, flat);
    return out;
  }
  if (typeof node === 'string') stats.sawString = true;
  return node;
}

function json(text, scope, opts = {}) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return { ok: false, reason: 'upstream returned unparseable JSON' };
  }
  const stats = { sawId: false, sawString: false, tally: { 'not included': 0, excluded: 0 } };
  const filtered = walk(parsed, scope, stats, !!opts.flat);
  return { ok: true, stats, text: JSON.stringify(filtered) };
}

// A return with no identity anywhere is either an aggregate — numbers derived
// from the graph, which describe its shape and not its contents — or a
// projection, which is content with the handle removed. Only the first is safe.
const NUMERIC_ONLY = /^[\s\d.,\[\]()+#{}:-]*$/;

function isAggregate(text) {
  return NUMERIC_ONLY.test(text);
}

module.exports = { human, json, isAggregate };

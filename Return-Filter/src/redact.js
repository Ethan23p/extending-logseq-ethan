'use strict';

// Every human rendering puts an exact db/id at a fixed position: the prefix of
// a `show` tree line, the first column of a `list`/`search` table row. That one
// fact is all this filter knows about Logseq.

const ID_LINE = /^(\s*)(\d+)(\s)([\s\S]*)$/;
const GLYPHS = /^([│├└─>\s]*)/; // │ ├ └ ─ > and spaces
const BLANK = /^\s*$/;
const TABLE_HEADER = /^id\s+\S/;
const COUNT = /^Count:\s*\d+\s*$/;
const REF_FOOTER = /^Referenced Entities\s*\(\d+\)\s*$/;

function marker(id, scope) {
  const title = scope.pageTitles[id];
  // A page's title is a name; a block's title is its content. Only pages are
  // in pageTitles, so only pages can ever be named here.
  return title ? `[redacted: ${title}]` : '[redacted]';
}

function classify(lines, scope) {
  const out = [];
  let lastAllowed = false;
  let seenAny = false;

  for (const line of lines) {
    if (BLANK.test(line)) {
      out.push({ type: 'pass', line });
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
      out.push({ type: 'id', id, allowed, indent: m[1], sep: m[3], rest: m[4] });
      continue;
    }

    // No leading id. In `show`, this is a continuation of the previous block's
    // multi-line title, so it inherits that block's disposition. With nothing
    // before it, it is unrecognised — and unrecognised means redacted.
    out.push({ type: 'cont', allowed: seenAny && lastAllowed, line });
  }
  return out;
}

function render(classified, scope) {
  const total = classified.filter((c) => c.type === 'id' && c.allowed).length;
  const lines = [];

  classified.forEach((c, i) => {
    switch (c.type) {
      case 'pass':
        lines.push(c.line);
        break;
      case 'count':
        lines.push(`Count: ${total}`);
        break;
      case 'refcount': {
        const after = classified
          .slice(i + 1)
          .filter((x) => x.type === 'id' && x.allowed).length;
        lines.push(`Referenced Entities (${after})`);
        break;
      }
      case 'id':
        if (c.allowed) {
          lines.push(`${c.indent}${c.id}${c.sep}${c.rest}`);
        } else {
          const glyph = GLYPHS.exec(c.rest)[1];
          lines.push(`${c.indent}${c.id}${c.sep}${glyph}${marker(c.id, scope)}`);
        }
        break;
      case 'cont':
        if (c.allowed) {
          lines.push(c.line);
        } else {
          const glyph = GLYPHS.exec(c.line)[1];
          lines.push(`${glyph}[redacted]`);
        }
        break;
    }
  });

  return lines.join('\n');
}

// Default-deny: a line survives verbatim only if it carries an allowed id, or
// is a known structural shape, or continues an allowed line. Anything else is
// redacted — so a rendering change costs legibility, never secrecy.
function human(text, scope) {
  const trailing = text.endsWith('\n');
  const lines = text.replace(/\n$/, '').split('\n');
  const result = render(classify(lines, scope), scope);
  return trailing ? result + '\n' : result;
}

// ---------------------------------------------------------------------------

function walk(node, scope, stats) {
  if (Array.isArray(node)) return node.map((n) => walk(n, scope, stats));
  if (node && typeof node === 'object') {
    if (Object.prototype.hasOwnProperty.call(node, 'db/id')) {
      const id = node['db/id'];
      stats.sawId = true;
      if (!scope.allowed.has(id)) {
        const title = scope.pageTitles[id];
        const out = { 'db/id': id, redacted: true };
        if (title) out['block/title'] = title;
        return out;
      }
    }
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = walk(v, scope, stats);
    return out;
  }
  if (typeof node === 'string') stats.sawString = true;
  return node;
}

function json(text, scope) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    return { ok: false, reason: 'upstream returned unparseable JSON' };
  }
  const stats = { sawId: false, sawString: false };
  const filtered = walk(parsed, scope, stats);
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

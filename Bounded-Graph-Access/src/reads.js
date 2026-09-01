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

// Runs of this many withheld rows or more collapse to a single line. Shorter
// runs keep their ids, which stay useful; a long run is just noise that buries
// what survived.
const COLLAPSE_AT = 3;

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
        lead, hasGlyph: /[│├└─>]/.test(lead),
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

function render(classified, scope) {
  const total = classified.filter((c) => c.type === 'id' && c.allowed).length;
  const lines = [];

  // Consecutive withheld rows with no tree glyphs are a flat list, so a run of
  // them collapses to one line — but only within the same category, since
  // "N excluded" and "N not included" are different claims and collapsing
  // across them would blur that. Tree lines keep their individual markers,
  // since there the indentation is the information.
  let run = [];
  const flush = () => {
    if (!run.length) return;
    if (run.length >= COLLAPSE_AT) {
      lines.push(`${run[0].indent}… ${fmt(run.length)} ${run[0].category} …`);
    } else {
      for (const c of run) {
        lines.push(`${c.indent}${c.id}${c.sep}${c.lead}${marker(c.id, scope)}`);
      }
    }
    run = [];
  };

  classified.forEach((c, i) => {
    // A dropped continuation emits nothing, so it must not break a run in two.
    const emits = !(c.type === 'cont' && !c.allowed);
    const collapsible = c.type === 'id' && !c.allowed && !c.hasGlyph;
    // A category change ends the run just as surely as a non-collapsible row
    // would — each collapsed line asserts one category, not a mix.
    const categoryChange = collapsible && run.length && run[0].category !== c.category;
    if ((emits && !collapsible) || categoryChange) flush();

    switch (c.type) {
      case 'pass':
        lines.push(c.line);
        break;
      case 'count':
        lines.push(`Count: ${fmt(total)}`);
        break;
      case 'refcount': {
        const after = classified
          .slice(i + 1)
          .filter((x) => x.type === 'id' && x.allowed).length;
        lines.push(`Referenced Entities (${fmt(after)})`);
        break;
      }
      case 'id':
        if (c.allowed) {
          lines.push(`${c.indent}${c.id}${c.sep}${c.rest}`);
        } else if (c.hasGlyph) {
          lines.push(`${c.indent}${c.id}${c.sep}${c.lead}${marker(c.id, scope)}`);
        } else {
          run.push(c);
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
        const out = { 'db/id': id, access: category(id, scope) };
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

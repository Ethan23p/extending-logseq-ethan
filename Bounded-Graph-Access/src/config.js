'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// The package's own directory. install.sh already stamps this path into both
// entry points, so it is the one location that is always known and always
// belongs to this install.
const PACKAGE_DIR = path.join(__dirname, '..');
const PACKAGE_CONFIG = path.join(PACKAGE_DIR, 'config.json');
const PACKAGE_CACHE = path.join(PACKAGE_DIR, 'cache.json');

// Where both files lived before they moved into the package directory.
const LEGACY_CONFIG = path.join(os.homedir(), '.bounded-graph-access.json');

const DEFAULTS = {
  // The real CLI, called directly so the shim never re-enters itself.
  // Taken from WindowsApps/logseq.cmd, which runs Logseq.exe as node.
  logseqExe: 'C:\\Logseq-DB-app\\Logseq.exe',
  logseqCli: 'C:\\Logseq-DB-app\\resources\\app.asar\\js\\logseq-cli.js',

  graph: 'Logseq-DB-Aurelius',

  // Anchors for the closure. Tags are matched on :block/name (lowercased
  // title). `includeAll` is the separate posture: everything except the
  // exclude closure, which `includeTags: []` does NOT express — that yields
  // workspace-only, the opposite.
  includeTags: ['creative'],
  includeAll: false,
  excludeTags: ['private'],

  // Writes may only touch this subtree. It is also folded into the read set,
  // so the agent can see what it has just written.
  workspacePage: "claude's workspace",

  cachePath: PACKAGE_CACHE,
};

function die(message) {
  process.stderr.write(`bounded-graph-access: ${message}\n`);
  process.exit(1);
}

// Env override wins outright; otherwise the package's own config; otherwise
// the legacy path in the home directory, which is migrated forward on sight.
function configPath() {
  if (process.env.BOUNDED_GRAPH_ACCESS_CONFIG) return process.env.BOUNDED_GRAPH_ACCESS_CONFIG;
  if (fs.existsSync(PACKAGE_CONFIG)) return PACKAGE_CONFIG;
  if (fs.existsSync(LEGACY_CONFIG)) return migrate();
  return PACKAGE_CONFIG;
}

// A `git pull` upgrade must not strand an existing install on a config the
// code no longer reads. Copy rather than move, so a half-finished upgrade
// still leaves the old file where the old code looks.
function migrate() {
  try {
    fs.copyFileSync(LEGACY_CONFIG, PACKAGE_CONFIG);
    process.stderr.write(
      `bounded-graph-access: config moved into the package directory — ` +
      `copied ${LEGACY_CONFIG} to ${PACKAGE_CONFIG}. ` +
      `The old file is still there and is now unused.\n`
    );
    return PACKAGE_CONFIG;
  } catch (e) {
    // Cannot write into the package directory. Reading the legacy file in
    // place is strictly better than falling back to defaults, which may be
    // wider than what the human configured.
    process.stderr.write(
      `bounded-graph-access: cannot copy config into ${PACKAGE_DIR} (${e.message}); ` +
      `still reading ${LEGACY_CONFIG}.\n`
    );
    return LEGACY_CONFIG;
  }
}

function read(p) {
  if (!fs.existsSync(p)) return {};
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    // A malformed config must not silently fall back to defaults that may
    // be wider than intended.
    die(`cannot parse ${p}: ${e.message}`);
  }
}

// `"all"` is a posture, not a tag list: everything except the exclude
// closure. It is also cheaper than the tag path — no include closure to
// compute, just the exclude closure and a not-in test.
function applyInclude(out, include) {
  if (include === 'all') {
    out.includeAll = true;
    out.includeTags = [];
  } else if (Array.isArray(include)) {
    out.includeAll = false;
    out.includeTags = include;
  } else if (include !== undefined) {
    die(`include must be an array of tag names or the string "all", got ${JSON.stringify(include)}`);
  }
}

// A profile names one posture. Reading one is fine; changing one is a
// hand-edit or a separate script — the shim never writes its own config,
// because Claude's shell calls go through the shim and that would be a lever
// the agent could pull on itself.
function applyProfile(user) {
  const out = Object.assign({}, user);
  // The flat form stays valid, and `includeTags: "all"` says the same thing
  // a profile's `include: "all"` does.
  if (user.includeTags !== undefined) applyInclude(out, user.includeTags);

  if (!user.activeProfile) return out;

  const profiles = user.profiles || {};
  const p = profiles[user.activeProfile];
  if (!p) {
    const known = Object.keys(profiles);
    die(
      `activeProfile "${user.activeProfile}" is not defined. ` +
      (known.length ? `Defined profiles: ${known.join(', ')}.` : `No profiles are defined.`)
    );
  }

  applyInclude(out, p.include);
  if (p.exclude !== undefined) {
    if (!Array.isArray(p.exclude)) die(`profile "${user.activeProfile}": exclude must be an array of tag names`);
    out.excludeTags = p.exclude;
  }
  if (p.workspacePage !== undefined) out.workspacePage = String(p.workspacePage).toLowerCase();
  if (p.graph !== undefined) out.graph = p.graph;

  delete out.profiles;
  return out;
}

function load() {
  const user = applyProfile(read(configPath()));
  return Object.assign({}, DEFAULTS, user);
}

module.exports = { load, applyProfile, DEFAULTS, PACKAGE_DIR, PACKAGE_CONFIG, PACKAGE_CACHE, LEGACY_CONFIG };

'use strict';

// The scoping proxy.
//
// `LOGSEQ_CLI_BASE_URL` points the Logseq CLI here instead of at the real
// db-worker server. Every read the CLI makes arrives as POST /v1/invoke; this
// forwards it, redacts the response against the current included set, and reports
// what it withheld. ADR-0002.
//
// Lifecycle is not managed here beyond the idle timer: a PreToolUse hook starts
// this process on demand. ADR-0005.

const http = require('http');
const fs = require('fs');
const transit = require('transit-js');

const cfgModule = require('./config');
const upstream = require('./upstream');
const scopeModule = require('./scope');
const redact = require('./redact');
const inject = require('./inject');
const writes = require('./writes');

// Methods that mutate. The db-worker's own write-methods list names 'transact',
// but the CLI actually writes through apply-outliner-ops — observed, not documented.
const WRITE_METHODS = new Set([
  'thread-api/apply-outliner-ops',
  'thread-api/transact',
  'thread-api/import-db-binary',
  'thread-api/import-edn',
  'thread-api/unsafe-unlink-db',
]);

function createProxy(config) {
  const state = {
    baseUrl: null,
    included: null,       // Set of node ids that may cross the boundary
    maxUpdated: null,     // change probe value the included set was computed at
    workspace: null,      // ids writes may target, refreshed with the included set
    inflight: null,       // single-flight guard for recomputation
    lastActivity: Date.now(),
    withheldSinceNotice: { rows: 0, nodes: 0, calls: 0, blankScoped: 0 },
  };

  async function ensureBaseUrl() {
    if (!state.baseUrl) state.baseUrl = await upstream.discover(config.graph);
    return state.baseUrl;
  }

  /**
   * Return the included set, valid for right now.
   *
   * Revalidates against max `:block/updated-at` on every call — milliseconds —
   * and recomputes only when it moved. Compared for inequality, not increase:
   * deleting the node holding the maximum lowers it.
   */
  async function currentIncluded() {
    const base = await ensureBaseUrl();

    if (state.included) {
      const now = await scopeModule.currentMaxUpdated(base, config.graph);
      if (now === state.maxUpdated) return state.included;
    }

    if (state.inflight) return state.inflight;
    state.inflight = (async () => {
      const computed = await scopeModule.computeFor(base, config.graph, config);
      state.workspace = await writes.workspaceClosure(base, config.graph, config);
      state.included = computed.included;
      state.maxUpdated = computed.maxUpdated;
      return computed.included;
    })();
    try {
      return await state.inflight;
    } finally {
      state.inflight = null;
    }
  }

  /**
   * Leave the withholding notice where a PostToolUse hook can find it.
   *
   * The proxy cannot reach the CLI's stderr — it is on the far end of an HTTP
   * connection — so the count is handed off through a file. Never records which
   * nodes were withheld, only how many.
   */
  function writeNotice() {
    const n = state.withheldSinceNotice;
    try {
      fs.writeFileSync(config.noticePath, JSON.stringify({
        at: Date.now(),
        withheldRows: n.rows,
        withheldNodes: n.nodes,
        calls: n.calls,
        blankScoped: n.blankScoped,
      }));
    } catch (_) { /* a missing notice must never fail the call */ }
  }

  /**
   * Gate a write against the workspace root.
   *
   * The workspace closure is cached alongside the included set and refreshed on the
   * same signal — a newly created block under the root must become writable
   * without restarting the proxy.
   */
  async function checkWrite(base, method, args) {
    if (method !== 'thread-api/apply-outliner-ops') {
      return {
        allowed: false,
        reason: `"${method}" is a write this gate cannot inspect. Refused rather than guessed at.`,
      };
    }
    await currentIncluded(); // refreshes state.workspace on the same probe
    if (!state.workspace || state.workspace.missing) {
      return {
        allowed: false,
        reason: `no node titled "${config.workspaceTargets.join(" or ")}" exists in this graph, ` +
          'so there is nowhere a write is allowed to land.',
      };
    }
    return writes.checkOutlinerOps(args, {
      config,
      workspace: state.workspace,
      resolve: (uuid) => writes.resolveUuid(base, config.graph, uuid),
    });
  }

  // How many rows a result holds, across the three containers a query can come
  // back in. `null` for anything else — a shape we cannot count is not a shape
  // we should call empty.
  function rowCount(result) {
    if (Array.isArray(result)) return result.length;
    if (transit.isSet(result)) { let n = 0; result.forEach(() => { n += 1; }); return n; }
    if (transit.isList(result)) return result.rep.length;
    return null;
  }

  /**
   * @param blankScoped a constrained query that came back with no rows at all.
   *
   * Pattern 1 withholds nothing, by construction: the rows outside the included
   * set are never matched, so there is no omission to count and the notice went
   * silent on the read path that needs it most. `show --page <out of scope>`
   * became a bare `page-not-found` — the exact "redacted read reads as absence"
   * failure that cost the most time in v0.1, reintroduced by the fix for RADAR
   * §14.
   *
   * Only the empty result is reported, not every constrained call. A line on
   * every query is wallpaper within a session, and an agent that has learned to
   * skip the line is back to silent filtering. A partially shortened result is
   * still unannounced; saying how much was left out would mean running the query
   * unconstrained to compare, which is the thing injection exists to avoid.
   */
  function recordWithholding(omissions, blankScoped = false) {
    if (!omissions.rows && !omissions.nodes && !blankScoped) return;

    // The counters accumulate across the several calls one CLI invocation makes,
    // then reset for the next. The reset signal is the notice file's absence:
    // the PostToolUse hook deletes it once it has reported, so a missing file
    // means the last window closed. Without this the counts only ever grew, and
    // a notice that visibly mismatches what just happened teaches the agent to
    // ignore the line — which turns semi-transparent filtering back into the
    // silent kind. RADAR §3.
    let noticePending = true;
    try { noticePending = fs.existsSync(config.noticePath); } catch (_) { /* assume pending */ }
    if (!noticePending) state.withheldSinceNotice = { rows: 0, nodes: 0, calls: 0, blankScoped: 0 };

    state.withheldSinceNotice.rows += omissions.rows;
    state.withheldSinceNotice.nodes += omissions.nodes;
    state.withheldSinceNotice.calls += 1;
    if (blankScoped) state.withheldSinceNotice.blankScoped += 1;
    writeNotice();
  }

  async function handleInvoke(payload) {
    const { method, argsTransit } = payload;

    // Default-deny. Anything neither a known write nor a listed read is refused
    // before it reaches the graph — a method this proxy has never seen has no
    // filtering pattern, and forwarding it unfiltered was v0.1's deepest
    // fail-open. ADR-0008.
    const pattern = config.readMethods.get(method);
    if (!pattern && !WRITE_METHODS.has(method)) {
      return {
        status: 403,
        body: {
          ok: false,
          error: `${method} is not available through the scoped proxy. ` +
            'Only the reads the CLI itself makes are forwarded, and this is not ' +
            'one of them — either it returns bulk graph data with no per-node ' +
            'structure to filter, or it is new and nobody has decided yet. ' +
            'Ask Ethan if you need it.',
        },
      };
    }

    const base = await ensureBaseUrl();
    const args = upstream.reader.read(argsTransit);

    // The db-worker is bound to one graph. A call for a different one would
    // otherwise be forwarded and fail with an opaque "repo does not match bound
    // repo" — and worse, a second graph is a second body of content this scope
    // set knows nothing about. Refuse explicitly.
    //
    // A call whose repo is missing or is not a string used to fall straight
    // through this check — the guard disarmed itself on exactly the malformed
    // input it exists to catch. It now refuses, for the same reason the method
    // table does: an unrecognised shape has no policy, so it does not proceed.
    const repo = Array.isArray(args) ? args[0] : null;
    const expectedRepo = `logseq_db_${config.graph}`;
    if (typeof repo !== 'string') {
      return {
        status: 403,
        body: {
          ok: false,
          error: `the scoped proxy could not tell which graph "${method}" targets, ` +
            'so it cannot apply a policy to the result. Refused rather than guessed at.',
        },
      };
    }
    if (repo !== expectedRepo) {
      return {
        status: 403,
        body: {
          ok: false,
          error: `the scoped proxy serves only "${config.graph}". ` +
            `This call targets "${repo.replace(/^logseq_db_/, '')}", whose contents it has no policy for.`,
        },
      };
    }

    if (WRITE_METHODS.has(method)) {
      const verdict = await checkWrite(base, method, args);
      if (!verdict.allowed) {
        return { status: 403, body: { ok: false, error: `scoped proxy refused this write: ${verdict.reason}` } };
      }
      // Writes are not redacted — they return acknowledgements, not content.
      return {
        status: 200,
        body: { ok: true, resultTransit: upstream.writer.write(await upstream.invoke(base, method, args)) },
      };
    }

    const included = await currentIncluded();

    // Pattern 1: constrain the query before it runs, so the graph answers within
    // the included set rather than the redactor trimming afterwards. This is what
    // makes an aggregate correct — `(count ?b)` has no row to drop, so filtering
    // the result can never mend it (RADAR §14). A query the injector cannot
    // understand is forwarded as it came and left to pattern 2, which is a
    // completeness loss and not a safety one. ADR-0008.
    //
    // args is [repo, [queryForm, ...inputs]]. The bindings go on the end of `:in`
    // and their values on the end of the inputs, so the caller's own inputs keep
    // their positions.
    let sendArgs = args;
    let queryForm = null;
    let constrained = new Set();
    if (pattern === 'query') {
      queryForm = Array.isArray(args) && Array.isArray(args[1]) ? args[1][0] : null;
      const injected = inject.constrain(queryForm, included);
      if (injected.ok) {
        sendArgs = [args[0], [injected.queryForm, ...args[1].slice(1), ...injected.extraInputs]];
        constrained = injected.constrained;
      }
    }

    const raw = await upstream.invoke(base, method, sendArgs);

    let redacted;
    if (pattern === 'query') {
      // Judged against the *original* find spec: the rewrite changed what the
      // query matches, not what its columns mean.
      redacted = redact.redactQueryResult(raw, queryForm, included, constrained);
    } else {
      redacted = redact.redactGeneric(raw, included);
    }

    recordWithholding(
      redacted.omissions,
      constrained.size > 0 && rowCount(redacted.result) === 0,
    );

    return {
      status: 200,
      body: { ok: true, resultTransit: upstream.writer.write(redacted.result) },
    };
  }

  const server = http.createServer((req, res) => {
    state.lastActivity = Date.now();
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const send = (status, body) => {
        const text = JSON.stringify(body);
        res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
        res.end(text);
      };

      if (req.url === '/scope-health') {
        return send(200, {
          ok: true,
          includedCount: state.included ? state.included.size : null,
          baseUrl: state.baseUrl,
        });
      }
      if (req.url !== '/v1/invoke') return send(404, { ok: false, error: 'not found' });

      let payload;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch (e) {
        return send(400, { ok: false, error: `unparseable request: ${e.message}` });
      }

      try {
        const { status, body } = await handleInvoke(payload);
        send(status, body);
      } catch (e) {
        // Fail loudly. The CLI surfaces this verbatim, which is what stops a
        // proxy problem from reading as "Logseq is broken".
        send(500, { ok: false, error: `scoped proxy: ${e.message}` });
      }
    });
  });

  let idleTimer = null;
  function startIdleTimer() {
    if (!config.idleTimeoutMs) return;
    idleTimer = setInterval(() => {
      if (Date.now() - state.lastActivity > config.idleTimeoutMs) {
        server.close(() => process.exit(0));
      }
    }, Math.min(60000, config.idleTimeoutMs));
    if (idleTimer.unref) idleTimer.unref();
  }

  return { server, state, currentIncluded, handleInvoke, startIdleTimer };
}

if (require.main === module) {
  const config = cfgModule.load();
  const { server, startIdleTimer } = createProxy(config);
  server.listen(config.port, '127.0.0.1', () => {
    startIdleTimer();
    process.stdout.write(`logseq scoped proxy listening on 127.0.0.1:${config.port}\n`);
  });
  server.on('error', (e) => {
    // Another instance winning the bind is the expected race between concurrent
    // Claude sessions, not an error. ADR-0005.
    if (e.code === 'EADDRINUSE') {
      process.stdout.write(`port ${config.port} already bound; another proxy is running\n`);
      process.exit(0);
    }
    process.stderr.write(`scoped proxy failed: ${e.message}\n`);
    process.exit(1);
  });
}

module.exports = { createProxy };

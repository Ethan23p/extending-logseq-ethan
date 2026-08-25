---
status: accepted
---

# The proxy is started on demand by a `PreToolUse` hook and exits when idle

[ADR-0002](0002-scoped-cli-wrapper.md) leaves the proxy's lifecycle open, noting
only that it has to be running. Ethan's constraint: he does not want to manage a
parallel process, and does not want one running permanently.

Those pull against each other only if treated as one requirement. What is
actually wanted is for **something else to own the lifecycle**; "not always
running" then falls out for free.

**Decision:** a `PreToolUse` hook on Bash ensures the proxy is alive before any
command that mentions `logseq` runs, and the proxy exits after an idle period.

The hook does one thing: if the command string contains `logseq`, connect to the
proxy's port; if nothing is listening, spawn it and wait for the bind. When the
proxy is already up this is a sub-millisecond TCP check.

## Why not the obvious alternatives

**`SessionStart` alone** — the candidate ADR-0002 named. It fires once, so
nothing recovers a proxy that dies mid-session, and teardown is awkward:
`SessionEnd` from one session must not kill a proxy other sessions are using, so
it needs refcounting. The `PreToolUse` form needs neither. It is **self-healing**
— a crashed proxy, a session that started before the proxy existed, and the idle
timeout firing during a long pause all recover on the next call rather than
looking like Logseq is broken.

**An always-on scheduled task at logon** — satisfies "don't manage it" and was
rejected by Ethan. Worth recording a second reason: a permanently-running process
that is only correct while it matches current policy is a thing that drifts
silently.

**MCP-as-supervisor** — Claude Code manages MCP server lifecycles, so a stdio
MCP server exposing no meaningful tools could exist purely to hold the proxy
port open. This sidesteps the objection that ruled MCP out as a *door*
(ADR-0002), because here MCP is only a process manager. Rejected anyway: it is
off-label enough that a reader of the config would have no idea why it is there,
and concurrent sessions mean multiple instances contending for one port.

## Why the substring test is not the rejected string splicing

ADR-0002 rules out `PreToolUse` `updatedInput` rewriting as string splicing that
fails in the unsafe direction. Testing whether a command contains `logseq` looks
superficially similar and is not the same thing.

That approach had to parse shell correctly in order to **modify** it, and a
mis-parse silently passed data through unfiltered. This one only decides whether
to run a health check. A false negative means the proxy may be down and the call
fails loudly; a false positive means a wasted port check. Neither direction
leaks anything, because the filtering itself does not depend on this test at
all.

## Measured cold-start budget

All measured 2026-08-25 against the live graph, Logseq desktop running.

| Step | Cost |
|---|---|
| Node process up and listening | **0.21 s** |
| CLI overhead floor (trivial query, 50,184 nodes) | 0.61 s |
| Allow set (`#creative` + descendants → 142 nodes) | 2.6 s |
| Deny set (combined → 565 nodes) | 2.6 s |

So a cold start costs roughly **five to six seconds**, and essentially all of it
is the two scope queries — the process itself is negligible. Whether the proxy
computes scope eagerly at startup or lazily on first request only moves which
call pays; the first Logseq call after an idle shutdown costs about five seconds
either way.

**Consequence: keep the idle timeout long.** Ethan floated shortening it below 30
minutes on the assumption that startup was nearly free. It is not — it is
dominated by query work — so 30 minutes stands as a floor rather than a ceiling.

These figures assume Logseq desktop is running and owns the db-worker server
(`owner-source electron`). If it is not, the first call also pays for booting a
db-worker over a 50k-node graph. That cost exists today with or without the
proxy.

## Concurrency

**Parallel CLI use is safe.** Verified 2026-08-25: four concurrent recursive
scope queries all returned identical correct results with no errors, no lock
contention, and no failures. This matches the architecture — reads are bare
`d/q` against an in-memory Datascript connection, and only `write-methods` take
a file lock (`db_worker_node.cljs:228-236`). The CLI attaches to the desktop
app's server rather than running its own, so the UI and the CLI already share
one connection.

**But parallel is not faster.** Those four queries took 7.8 s wall against 2.6 s
for one — roughly 3× the work in 3× the time. The db-worker is single-threaded,
so concurrent reads queue rather than overlap. Safe, not accelerated.

Two consequences for the proxy:

1. **Single-flight the scope computation.** Ten simultaneous calls arriving at a
   cold proxy must not launch ten scope queries; they would queue rather than
   fail, but that is ~25 s of avoidable latency. Memoise the in-flight promise.
2. **Nothing else needs locking.** The proxy's only shared mutable state is the
   cached scope set. Concurrent reads of it are fine.

## Cache staleness

The scope set drifts as Ethan tags things — see the re-baselining note in
[ADR-0004](0004-exposure-policy-semantics.md), where every count moved within two
days. A set cached for a whole session can therefore go stale mid-session.

A TTL on the cache is the simple answer, and it composes with the idle timeout:
recompute if the cached set is older than the TTL, at the same ~5 s cost as a
cold start.

`logseq server list` prints a `revision` column, which would be a cheaper
invalidation signal if it tracked transactions — but the observed value
(`b09316a`) is shaped like a git short SHA, so it is probably the app build
revision and not a data revision. **Unverified; check before relying on it.**

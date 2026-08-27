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
| Node process up and listening | 0.21 s |
| Scope set, via the recursive `parent` rule | ~5.2 s |
| Scope set, via flat edges + JS closure ([ADR-0006](0006-closure-computed-outside-datalog.md)) | **~0.4 s** est. |

The original figure for this ADR was five to six seconds, dominated entirely by
the two recursive scope queries. [ADR-0006](0006-closure-computed-outside-datalog.md)
removes that: a cold start is now a fifth of a second of process plus roughly
four tenths of a second of scope computation.

**Consequence: the idle timeout stops mattering much.** An earlier revision of
this ADR argued for keeping it long — 30 minutes as a floor — because restarting
was expensive. At ~0.6 s total it is a matter of taste. 30 minutes remains a
reasonable default for the plain reason that it keeps the process out of the way
without ever being noticeable.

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

The included set drifts as Ethan associates things — see the drift table in
[ADR-0004](0004-exposure-policy-semantics.md), where every count moved within two
days. Those particular counts are superseded, but the lesson is the point and it
outlived them. A set cached for a whole session goes stale mid-session, and the
unsafe direction is real: newly excluded content continuing to cross.

**Revalidate on every request against `:block/updated-at`.** Query the maximum
value; if it differs from the cached one, recompute. Measured at 0.61 s through
the CLI, which is the process-spawn floor — from inside the proxy over HTTP it is
a few milliseconds. Combined with [ADR-0006](0006-closure-computed-outside-datalog.md)
this gives per-request overhead of roughly nothing, and ~0.4 s on the first
request after any graph edit.

Two details that matter:

- **Compare for inequality, not increase.** Deleting the node that holds the
  maximum timestamp lowers the max. `!=` catches that; `>` does not.
- **The unsafe direction is always covered.** Anything that newly withholds
  content — tagging `#private`, writing under the diary — is a modification that
  bumps a timestamp. The failure mode this probe can miss is a pure deletion,
  and a deleted node cannot leak.

`logseq server list` prints a `revision` column that looked like a cheaper
signal. **It is not: `b09316a` is a commit in the Logseq source tree**, dated
2026-07-12 — the app build revision, unrelated to graph data. Verified with
`git cat-file`. Dead end, recorded so nobody retries it.

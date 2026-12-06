# B10f: Make the sinkhole wait for silent connections before it reports them

> **Decided 2026-12-06 (D117 to D121).** Recommended by [E14](../done/E14-sinkhole-handshake-race.md) and approved by the owner: 'Approve (Recommended)' (D117), so an agent builds it. The owner chose '5 s (Recommended)' for the bound (D118), 'Yes, stays listed (Recommended)' for a connection that Chrome closes silent (D119), 'Yes, skip it (Recommended)' for callers that discard the list (D120), and 'No, not now (Recommended)' for a GitHub workflow on a spike branch to try the CI image (D121).

| Field | Value |
|---|---|
| ID | `B10f` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (follow-up to row 10); decision D102 |
| Depends on | E14 |
| ADRs | None |
| Branch | `fix/b10f-sinkhole-waits-for-silent-connections` |
| PR title | `fix(harness): wait for a silent connection to name its destination before reporting it` |
| Size | S (about 40 changed lines in `src`, about 100 in tests) |
| PR | — |

## Goal

Stop a clean page from failing with `a connection that named no destination` when one of Chrome's connections is still in its SOCKS5 handshake at a check. A new wait, `settled`, returns when no open connection is silent or after a bound, and each check calls it first. A connection that is still silent at the bound, or that the browser closed without a request, stays listed, so the session-end check still reports it.

## Context

- [E14 results](../../research/capture-engine/sinkhole-handshake-race.md): Chrome opens a third connection per page that carries no request, so nothing the page does makes the quiet check wait for it. A handshake held back 1.2 s or more made `openChromeSession` fail in 2 of 15 to 15 of 15 runs, and `openLivePage` failed at 4 s. A grace period failed 20 of 20 (at 1 s it expired, at 3 s the strict end check still listed the connection). A wait of up to 5 s before the check passed.
- The failure always errs toward a false failure; no score passes wrongly because of it.
- Callers of `notPassedOn()`: `in-chrome.ts` (`refusedConnections`, called three times), `open-offline.ts` (`watchIsolated`, which reads after the browser ends), `open-offline-engines.ts` and `offline-lifecycle.test.ts`.

## Scope

**In scope:** `Sinkhole` gets `settled(): Promise<void>`; `notPassedOn()` stays synchronous; `in-chrome.ts` awaits `settled()` before each of its three reads; `watchIsolated` and the engines' path await it before the browser is killed or closed, and read the list after, as now (a connection made between the wait and the kill must still be reported); tests that hold a connection open without bytes.

**Out of scope:** the egress proxy (C8b to C8d); step limits (B10e); the quiet-second logic in `fallQuiet`; a time-based grace period (E14 shows it does not work).

## Target files

| File | Change |
|---|---|
| `packages/harness/src/sinkhole.ts` | track silent open connections; `settled()` waits until none is silent or `settleMs` has passed; `startSinkhole(localOrigins, { settleMs })` with a default of 5000; `notPassedOn()` unchanged |
| `packages/harness/src/in-chrome.ts` | `refusedConnections` is async and awaits `settled()` first; its three callers await it |
| `packages/harness/src/open-offline.ts` | in `watchIsolated`, await `settled()` inside the browser callback after `watchPage`; keep reading the list after the browser ends |
| `packages/harness/src/open-offline-engines.ts` | await `settled()` before the browser closes; keep the read where it is |
| `packages/harness/test/sinkhole.test.ts` | the cases below |
| `docs/agents/commands.md` | one line on the wait, if the harness section describes the sinkhole |

## Steps

- [ ] Read the E14 page and the spike's `sinkhole.ts` on branch `spike/e14-sinkhole-handshake-race`. Reuse the idea, not the code: the spike polls every 10 ms and reads environment variables.
- [ ] Keep a set of connection numbers that have arrived, are open and have not named a destination. Remove a number when its request is parsed or its socket closes.
- [ ] Resolve waiters when the set empties, with an event, not a poll. Resolve them also at the bound and at `close()`, and clear the bound's timer when a wait ends early, so that no 5 s timer keeps the process alive.
- [ ] Leave `notPassedOn` as it is: a closed silent connection stays listed as `a connection that named no destination`. `offline-lifecycle.test.ts` (line 123) reads it synchronously and keeps working.
- [ ] Put the wait before the kill in `watchIsolated` and the engines' path, because the kill closes a half-open connection and leaves it silent. Callers that discard the list (state, pixels, boxes, reference, resources) skip the wait (D120, owner-approved): give them a way to leave it out, such as a call that does not await `settled()`, and test that no wait occurs for them.
- [ ] Rerun the E14 delay run once for the record in the PR, with the hold-back switch on a scratch branch and not committed.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A connection that sends nothing and stays open | Listed after `settleMs`; `settled()` took about `settleMs` |
| A connection that sends its greeting after 300 ms and its request 100 ms later | Not listed; the call returned when the request was parsed |
| The same, with delays of 0, 10, 100 and 1000 ms between pieces | Not listed in any case |
| A connection that sends nothing and closes | Listed once the sinkhole sees the close, within half of `settleMs` |
| A request to a destination that is not local | Listed as `name:port` at once, without waiting |
| No connection at all | `settled()` returns at once; the list is `[]` |
| `close()` while `settled()` waits | It returns; it does not hang the test run |
| Two silent connections, one names itself during the wait | Only the other is listed |

## Acceptance criteria

`notPassedOn()` returns no entry for a connection that names a local origin within the bound, and still lists a connection that stays silent or is closed silent. No wait occurs when no connection is silent. The existing sinkhole tests pass with the awaited call.

## Tests

Unit tests in `sinkhole.test.ts` with raw sockets. Cases with a silent connection that stays silent use a `settleMs` of 200 ms and must take at least 190 ms and under 2 s; cases that name themselves late (greeting, then request, at 300 ms, or with 0, 10, 100 and 1000 ms between pieces) use 10000 ms. Each case waits until `arrivals()` counts the connection before it calls `settled()`. No Chrome test is added: the existing Chrome tests cover the callers, and a hold-back switch would add test-only code to `src`.

## Verification

```sh
pnpm -r run build
node --test packages/harness/test/sinkhole.test.ts
make ci
```

## Docs to update

`docs/agents/commands.md` if it describes the sinkhole. 

## Risks and open questions

- **The bound is a proposal.** 5 s is about 18 times the slowest natural handshake outside E14's deliberate 1.5 s stall (279 ms), and over 3 times that stall (1,507 ms) and short against a session limit. A longer bound costs a failing run more time; a shorter one fails sooner under extreme load.
- **A browser killed mid-handshake** leaves a closed silent connection, and the check lists it. That is the intended meaning. The wait runs before the kill in `watchIsolated`, so a normal end meets it only for a connection that arrives between the wait and the kill. That window is small, and the connection is reported on purpose.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] `/write-readable-code` run on the diff and its findings fixed in a separate commit
- [ ] Both review rounds run (first on Opus, second independent, also Opus); findings and fixes in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make ci` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

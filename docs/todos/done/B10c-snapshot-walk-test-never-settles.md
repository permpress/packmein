# B10c: Find why `snapshot-walk.test.ts` never settles under load

| Field | Value |
|---|---|
| ID | `B10c` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (follow-up to row 10) |
| Depends on | B10 |
| ADRs | None |
| Branch | `fix/b10c-snapshot-test-settles` |
| PR title | `fix(harness): fail Chrome test steps that never settle, and stop the page server from outliving a failed hook` |
| Size | S (under 200 changed lines) |
| PR | [#74](https://github.com/permpress/packmein/pull/74) |

## Goal

Stop `packages/harness/test/snapshot-walk.test.ts` from hanging a whole `make ci`. Under load (a load average of 235 or more) the file ended with the Node test runner's message `'Promise resolution is still pending but the event loop has already resolved'`, and the run hung twice. Give each test its own limit and a failure message that names what it waited for, find the awaited promise that never settles, and check the other Chrome suites for the same pattern.

## Context

- Evidence in the session scratch (not committed): `/private/tmp/claude-501/c1a/ci-run2-loadfail.out` and `/private/tmp/claude-501/b11a/ci2.out` (also `/private/tmp/claude-501/b11a/ci.out`). In the first, `snapshot-walk.test.ts` ran for 539,913 ms; 'a page cannot take over the walk through Object.prototype, options or its own globalThis' took 109,338 ms and failed, and the next test failed in 0.5 ms. In the second, the file ended at 149,590 ms with the message above. The same runs failed many other Chrome tests after minutes (`hostile-fuzz`, `hostile` cases and the box measures), so the pattern may be wider than this file.
- `BROWSER_TEST` in `packages/harness/test/offline-helpers.ts` sets `timeout: 120_000` for each test, yet the file ran far past that: a test timeout does not cancel the awaited work, and a hook (`before` or `after`) has none.
- `openChromeSession` in `packages/harness/src/in-chrome.ts` and `withTimeLimit` in `packages/harness/src/chrome.ts` bound the browser's whole run, not one `evaluate`.
- `docs/agents/commands.md`: do not run two `make ci` at once; the suites start many Chrome processes and time out under load.

## Scope

**In scope:** a per-test timeout and a failure message in `snapshot-walk.test.ts`; finding which awaited promise does not settle (a `Runtime.evaluate` reply that never comes, a session `close`, or a `before` hook); a fix at the cause if it is in harness code; a look at `snapshot-hostile.test.ts`, `snapshot-text.test.ts`, `hostile.test.ts`, `hostile-fuzz.test.ts`, `verify-browser.test.ts` and `repair-browser.test.ts` for the same pattern, with the same limit where they have none.

**Out of scope:** making the suites faster; a lock or queue script (the owner does not want one in the repository); changing `make ci`.

## Target files

| File | Change |
|---|---|
| `packages/harness/test/snapshot-walk.test.ts` | each `evaluate` and each session close runs under a limit that rejects with a message naming the step |
| `packages/harness/src/in-chrome.ts` | an optional limit on `evaluate` and `close` that rejects with the step's name, if the cause lies here |
| `packages/harness/test/offline-helpers.ts` | a shared helper for the limit, if more than one file needs it |
| the other Chrome suites | the same helper, where they await a browser without a limit |

## Steps

- [ ] Reproduce: run `snapshot-walk.test.ts` alone, then with the machine loaded by a few Chrome-starting suites of your own (not another agent's run), and note which test stops first and what it awaited.
- [ ] Add the limit and the message; a limit is a few times a test's normal time (this file takes about 40 s alone), and the message says the step, the limit and the load average.
- [ ] Find the promise that does not settle. Likely suspects to check, not conclusions: an `evaluate` that never replies after the page's own script throws, and `close` waiting for a target that is gone.
- [ ] Fix the cause if it is in our code; if it is Chrome's slowness, say so in the Implementation Record with the numbers.
- [ ] Read the other Chrome suites for `await` on a browser call with no limit; add the helper there.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A test whose `evaluate` never replies (a fake session in a unit test of the helper) | Rejects at the limit with a message that names the step; the file continues |
| A `before` hook that never settles | Fails at its limit with a message; `after` still closes the session |
| A normal run | No new failure; the file's time grows by nothing measurable |
| The limit passes while the browser is merely slow | The failure message shows the limit and the load, so a reader can tell |

## Acceptance criteria

A hung step fails its test within its limit and names itself, and the file never ends on the runner's `event loop has already resolved` message. The cause is found, or the Implementation Record says why it was not. `make ci` passes, run alone.

## Tests

A unit test of the limit helper with a fake that never settles (at least 3 cases). The real suites are the check; no new Chrome test is added.

## Verification

```sh
pnpm -r run build
node --test packages/harness/test/snapshot-walk.test.ts
make ci
```

## Docs to update

`docs/agents/commands.md` if the helper changes how a Chrome test is written.

## Risks and open questions

- **A limit hides a real slowness.** The message shows the load so the cause is not mistaken for a hang.
- **The cause may be Chrome under load**, not our code; then the limit and the message are the whole fix.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-06)

### Cause

Two faults met, and the second one hung the run.

1. The shared session of `snapshot-walk.test.ts` was opened with the default `TIME_LIMIT_MS` of 60 s, which covers the whole session, not one step. The file takes about 40 s alone, so under a load of 200 or more the limit passed during the file. `withTimeLimit` then killed Chrome. The tests after that point failed at once with `Chrome exited early (SIGKILL)`, in 0.5 to 3 ms, as in the evidence.
2. The `after` hook called `session.close()` and then `pages.close()`. `close()` waits for the browser's run, which had already rejected, so it threw, and `pages.close()` never ran. The fixture server kept listening, and `node --test` does not exit while a server listens: the file's process sat at 0% CPU with no Chrome. A small file with a listening server and a throwing `after` hook (outside the repository) reproduced the hang without Chrome: the runner printed the test results and never exited.

The runner's message `'Promise resolution is still pending but the event loop has already resolved'` is not proof of a promise that never settles. Node prints it as the reason whenever the root hook's file ends at process exit or at a termination signal, so it appeared when something finally ended the hung child. I found no dropped resolver, no `AbortSignal.any` loss and no `close` that waits on a dead target; after Chrome exits `connect` rejects every waiting command.

I did not reproduce the stall with Chrome under load, because another agent's `make ci` held the machine for the whole session. The cause rests on the three evidence files, the stalled output of the C1c run, the code and the Chrome-free reproduction.

### What was built

- `packages/harness/test/step-limit.ts`: `withinLimit(step, limitMs, work)` rejects with `<step> did not settle within <limit> ms (load average <n>)`, the load read when the limit passes. `withStepLimits` puts each `evaluate`, `evaluateIsolated`, `readTrueTree` and `close` of a session under it (100 s, below the 120 s of `BROWSER_TEST`) and names the expression. `openLimitedSession` opens under the same limit and closes a session that arrives after it. `FILE_SESSION_LIMIT_MS` (15 minutes) is the session limit for a shared session.
- `snapshot-walk.test.ts`: the shared session takes `FILE_SESSION_LIMIT_MS`, and the `after` hook closes the page server in a `finally`.
- `verify-browser.test.ts`: same session limit (it also used the 60 s default across a whole file). `verify-browser` and `repair-browser` guard `session?.close()`.
- The other Chrome suites (`hostile`, `hostile-fuzz`, `repair-browser`, `snapshot-hostile`) open sessions through `openLimitedSession`. `docs/agents/commands.md` says how to write a Chrome test.
- `step-limit.test.ts`: four cases with fakes that never settle.

### Deviations

- The branch is `fix/b10c-snapshot-test-settles`, by the owner's assignment, and the PR title says `fix`, because the change fixes the hang.
- No change to `in-chrome.ts` or `chrome.ts`: the limits live in the test helper, as the todo allows. The browser's own whole-session limit is unchanged.

### Open

- Follow-up: [B10e](../ready/B10e-step-timeout-closes-the-browser.md) closes two open items below (a timed-out step leaves its Chrome running, and `snapshot-text.test.ts` and some `evaluateInChrome` calls have no step limit) and the `own` session in `verify-browser.test.ts` that closes outside a `finally` (D104, D105).
- A step that times out is abandoned, not cancelled. A page stuck in a loop keeps Chrome busy, so later steps of the same shared session fail at their own limit.
- A step that times out leaves its Chrome running until the session's own limit (15 minutes for a shared session, 30 for `hostile.test.ts`), so the file ends within that limit, not at the step's.
- Sessions that tests open with the default 60 s limit still fail with the browser's message ("the browser did not finish within 60000 ms") before the 100 s step message can appear. The message names no step. The owner chose to keep the 60 s default (D103).
- `snapshot-text.test.ts` and some `evaluateInChrome` calls in `verify-browser.test.ts` have no step limit; they are bounded by the browser's session limit only.
- A separate load failure in `c1a/ci-run2-loadfail.out`: `the page asked for more than the local origins: a connection that named no destination`. The sinkhole counts a connection when it arrives, so one still in its handshake when the session checks reads as refused. The owner asked for a research todo: [E14](../done/E14-sinkhole-handshake-race.md) (D102). Its [results](../../research/capture-engine/sinkhole-handshake-race.md) (2026-12-06) offer a slow handshake of Chrome's third connection as the likely cause, consistent with the CI failure but not reproduced from it, and recommend a bounded wait ([B10f](../ongoing/B10f-sinkhole-waits-for-silent-connections.md), awaiting the owner).
- make ci result: the local run through the CI queue was skipped. The queue was blocked by a stall of the kind this PR fixes (another agent's run idle for 20 minutes), and the load average was above 400, so no Chrome test file was run locally either. `pnpm run check-code` and the unit test of the helper passed locally; GitHub's `code` job (the full `make ci`, with Bun) was the gate.

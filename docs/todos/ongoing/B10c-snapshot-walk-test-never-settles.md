# B10c: Find why `snapshot-walk.test.ts` never settles under load

| Field | Value |
|---|---|
| ID | `B10c` |
| Status | `ongoing` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (follow-up to row 10) |
| Depends on | B10 |
| ADRs | None |
| Branch | `fix/b10c-snapshot-test-settles` |
| PR title | `test(harness): fail snapshot-walk tests that never settle, with a message` |
| Size | S (under 200 changed lines) |
| PR | — |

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

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

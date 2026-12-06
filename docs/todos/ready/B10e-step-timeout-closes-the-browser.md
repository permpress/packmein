# B10e: Put every Chrome test step under a limit, and close the browser when a step times out

| Field | Value |
|---|---|
| ID | `B10e` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (follow-up to row 10); decisions D104 and D105 |
| Depends on | B10c |
| ADRs | None |
| Branch | `fix/b10e-step-timeout-closes-browser` |
| PR title | `fix(harness): limit the remaining Chrome steps, and close the browser when a step times out` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Finish what [B10c](../done/B10c-snapshot-walk-test-never-settles.md) left open in two ways. First, every Chrome call in the harness tests runs under the step limit, so a hung step names itself. Second, a step that times out closes the browser session it ran on. Today the step is abandoned and Chrome stays up until the session's own limit, 15 minutes for a shared session. The owner answered 'yes' to both questions on 2026-12-06 (D104, D105).

## Context

- B10c's Implementation Record lists the open items this todo closes: `snapshot-text.test.ts` and some `evaluateInChrome` calls in `verify-browser.test.ts` have no step limit, and a step that times out leaves its Chrome running.
- `packages/harness/test/step-limit.ts`: `withinLimit`, `withStepLimits` and `openLimitedSession`. A timed-out step rejects with its name, but the session stays open, so the browser lives until `TIME_LIMIT_MS` of the session.
- `evaluateInChrome` in `packages/harness/src/in-chrome.ts` opens a session, evaluates each expression and closes. `snapshot-text.test.ts` calls it once (line 93), and `verify-browser.test.ts` calls it at lines 188, 244 and 257. The last call sets `timeLimitMs: 4000` on purpose, to test the browser's own limit.
- `verify-browser.test.ts`, near lines 211 to 217: the test 'parsing a hostile page runs nothing and asks for nothing' opens `own` and calls `own.close()` after the assertions, outside a `finally`. When an assertion or a step fails, `own` stays open. B10c's record did not list this; the B10c review found it.
- [E14](../done/E14-sinkhole-handshake-race.md) is separate: it concerns the sinkhole, not the step limit.

## Scope

**In scope:** a step limit on `snapshot-text.test.ts` and on every remaining `evaluateInChrome` call, through the step-limit helper; a close of the session when one of its steps times out; a test with a fake that never settles; a real-Chrome check that no Chrome process is left; the `finally` around `own` in `verify-browser.test.ts`.

**Out of scope:** the default 60 s session limit (D103 keeps it); faster suites; changes to `make ci`; the sinkhole (E14).

## Target files

| File | Change |
|---|---|
| `packages/harness/test/step-limit.ts` | a timed-out step closes its session; a variant of `evaluateInChrome` that runs under the limit |
| `packages/harness/test/step-limit.test.ts` | a case with a fake session whose step never settles: it rejects with the step's name and the fake's `close` is called once |
| `packages/harness/test/snapshot-text.test.ts` | the call at line 93 goes through the helper |
| `packages/harness/test/verify-browser.test.ts` | the remaining `evaluateInChrome` calls go through the helper; `own` closes in a `finally` |
| `docs/agents/commands.md` | one line: a step limit closes the browser |

## Steps

- [ ] Read B10c's record and `step-limit.ts`. Decide where the close belongs: in `withStepLimits` (on a timeout, call the wrapped session's `close` without waiting for the stuck step) or in `withinLimit`'s caller. Record the choice.
- [ ] Make the timeout close the session. The close must not hang the rejection: if `close` itself does not settle, the step's error still arrives at its limit.
- [ ] Add a helper that does what `evaluateInChrome` does under the step limit, and move `snapshot-text.test.ts` and the `verify-browser.test.ts` calls onto it. Keep the call that sets `timeLimitMs: 4000`, because it tests the browser's own limit; give it a limit above 4 s so that the browser's message still wins.
- [ ] Wrap `own` in `verify-browser.test.ts` in `try` and `finally`, and close it there.
- [ ] Write the fake-session test and the real-Chrome check below.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A fake session whose `evaluate` never settles | Rejects at the limit with the step's name; the fake's `close` was called once |
| A fake whose `evaluate` and `close` both never settle | Rejects at the limit with the step's name; the call does not wait for `close` |
| A step that settles in time | No close; the session stays usable for the next step |
| A step that rejects with a page error before the limit | The session is not closed by the limit; its own cleanup runs as before |
| A test that fails an assertion after opening `own` | `own` is closed by the `finally` |

## Acceptance criteria

A step that exceeds its limit fails with its name and its Chrome is gone, not left until the session limit. Every `evaluateInChrome` call in the harness tests runs under a step limit, except the one that tests the browser's own limit, which says why. The check of Chrome processes finds none left after a timed-out step.

## Tests

- A unit test with a fake that never settles (the cases above), in `step-limit.test.ts`.
- A real-Chrome check: open a limited session with a short step limit, run `while (true) {}`, wait for the rejection, then list the processes whose command line holds the session's temporary profile folder (`ps -axo command`, matched on that path). None remain within a few seconds. The test must read only its own folder, never match `chrome` by name, and kill nothing it did not start.

## Verification

```sh
pnpm -r run build
node --test packages/harness/test/step-limit.test.ts
node --test packages/harness/test/verify-browser.test.ts
make ci
```

## Docs to update

`docs/agents/commands.md` (one line on the step limit closing the browser). Add a note to B10c's open items that this todo closes them.

## Risks and open questions

- **A close during a stuck page.** A page in an infinite loop may make `close` slow; the kill path of the launcher must not wait for the page. Check this with the real-Chrome test.
- **A step limit that fires while the machine is merely slow** now ends the session, so later steps of a shared session fail with a closed-session message. The step's own message shows the limit and the load, so a reader can tell.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

# C2c: Finish three loose ends of the Chrome launcher

> **Decided 2026-12-06 (D133).** The owner chose 'Fold into C9b/C2c review (Recommended)': when C2c is reviewed, check the 10 s registration timeout of C5a that can leave an early script on the caller's tab.

> **Decided 2026-12-06 (D92).** The owner chose 'Yes, one small todo (Recommended)' for the three items that the C2a record left open. This todo should wait for the first real-page run of [C14](C14-chrome-step-gate.md), which shows which of the three matter; it is ready to claim before then if the owner asks for it. The plan sequences it after C14.

| Field | Value |
|---|---|
| ID | `C2c` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.4 (decision D92) |
| Depends on | C2a |
| ADRs | None |
| Branch | `fix/c2c-launcher-follow-ups` |
| PR title | `fix(node): add write backpressure, a piece cap and candidate fallback to the launcher` |
| Size | S (under 200 changed lines with tests) |
| PR | — |

## Goal

Close three items that [C2a](../done/C2a-node-find-and-launch-chrome.md) listed as not done: `pipeConnection` should slow its writes when Chrome reads slowly and cap the pieces of one message, `launchChrome` should try the next Chrome candidate when the first fails `--version`, and a deliberate `close()` should end the connection without a crash-style reason.

## Context

- C2a, Implementation Record, "Open": "write backpressure and a cap on the number of pieces of one message in `pipeConnection`; trying the next candidate when the first executable fails `--version`; ending a deliberate `close()` without a crash-style reason to the client."
- `packages/node/src/pipe.ts`: `pipeConnection` and `MAX_MESSAGE_BYTES_LIMIT`. `packages/node/src/find.ts` and `version.ts`: the candidate search and the `--version` check. `packages/node/src/launch.ts`: `close()`.
- D91 (2026-12-06) keeps the 2 s wait of `close()`; this todo does not touch it.
- The first real-page run (C14) shows how large and how slow real messages are, whether a machine has two Chromes of which the first is broken, and whether a client acts on a crash-style reason. Until then each item is a guess.

## Scope

**In scope:** the three items above, each with its tests.

**Out of scope:** the wait time of `close()` (D91); proxy and egress flags (C8d); Windows; any change to `@packmein/cdp`.

## Target files

| File | Change |
|---|---|
| `packages/node/src/pipe.ts` | wait for `drain` before the next write; cap the pieces of one incoming message; a deliberate close ends the connection with a reason that says so |
| `packages/node/src/find.ts`, `launch.ts` | try each candidate in order; the first that answers `--version` with an acceptable version starts |
| `packages/node/test/pipe.test.ts`, `launch.test.ts` | (extend) tests for the three items |
| `packages/node/README.md` | what each change does |

## Steps

- [ ] Backpressure: when `write` returns false, hold the next message until `drain`; a message that waits longer than the command timeout rejects with the client's own timeout, not a new error. A slow reader must not grow the queue past one message per caller of `send`.
- [ ] Piece cap: count the pieces of one message that arrive without the `\0` end mark; past `maxMessagePieces` (default 4,096, a number checked like `maxMessageBytes`), close the connection with `message-too-large`, the same reason as the byte limit.
- [ ] Candidate fallback: when the first candidate fails `--version` (does not run, times out, prints no version, or is below the floor), try the next; `NO_BROWSER` names every candidate it tried and why each failed, and none of the failures is hidden by a later success in the error text of a capture that works.
- [ ] Deliberate close: after `close()` starts, the connection's end event carries a reason that the client reads as `closed` (a requested end), not as a crash or a lost connection. A crash of Chrome still gives the crash reason.
- [ ] Update the README and the C2a record's Open list with a dated pointer to this todo.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A reader that stops reading while 1,000 messages are sent | Writes wait; memory stays bounded; the commands time out as usual |
| A message of 5,000 pieces, each of 1 byte | The connection closes with `message-too-large` |
| The first candidate is a script that exits 1, the second is Chrome | Chrome starts; no error |
| Every candidate fails | `NO_BROWSER` listing each path and its reason |
| `close()` while commands wait | They reject with the requested-close reason |
| Chrome is killed from outside | The crash reason, as before |

## Acceptance criteria

Each row has a test on Node and Bun, except where a test needs real Chrome (Node only, as in C2a). A planted fault for each: remove the drain wait, remove the piece count, stop after the first candidate, report every close as a crash; the matching test fails.

## Tests

At least 8 cases in `packages/node/test`.

## Verification

```sh
pnpm --filter @packmein/node exec node --test test/pipe.test.ts test/launch.test.ts
bun test packages/node/test/pipe.test.ts
make ci
```

## Docs to update

`packages/node/README.md`, `docs/agents/layout.md` if a file moves, and [the ready README](README.md).

## Risks and open questions

- The three items are guesses until C14's real-page run. If the run shows that one does not matter, drop it from this todo and say so in the Implementation Record.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

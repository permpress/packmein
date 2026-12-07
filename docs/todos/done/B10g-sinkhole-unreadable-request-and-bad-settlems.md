# B10g: List an unreadable request at once, race the wait against a lost page, and check `settleMs`

> **Decided 2026-12-07 (D139 to D141).** The owner chose 'Yes (Recommended)' for each of the three changes below, after the review of [B10f](../done/B10f-sinkhole-waits-for-silent-connections.md). For the extra tests that review proposed, the owner chose 'None of them (Recommended)' (D142): they are not in scope.

| Field | Value |
|---|---|
| ID | `B10g` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (follow-up to row 10); decisions D139, D140 and D141 |
| Depends on | B10f |
| ADRs | None |
| Branch | `fix/b10g-sinkhole-followups` |
| PR title | `fix(harness): list an unreadable request at once and check the sinkhole's wait` |
| Size | S (under 100 changed lines in `src`, under 150 in tests) |
| PR | [#99](https://github.com/permpress/packmein/pull/99) |

## Goal

Close three gaps that B10f's record lists as open. A connection that sends bytes the sinkhole cannot parse now leaves the silent set at once, so a check does not wait 5 s for it. A page that crashes during the wait is reported as lost, not as a refusal. A `settleMs` that Node's timer cannot honour fails loudly.

## Context

- B10f's Implementation Record, Open: "`settleMs` is not validated: a value above 2^31-1 fires after 1 ms"; "A connection whose greeting or request never parses (for example an address given as numbers) stays silent until it closes, so each check waits the bound for it"; "`refusedConnections` does not race the wait against a lost page".
- `packages/harness/src/sinkhole.ts`: `parseRequest` returns `undefined` for a greeting or request it cannot read. A connection leaves the `silent` set only when its request is parsed or its socket closes.
- `packages/harness/src/in-chrome.ts`: `refusedConnections(sinkhole)` awaits `settled()` and is called three times. The page's `lost` signal exists in that module (`unlessAborted(lost, ...)`).
- D119 stays: a connection that is listed stays listed, so no run passes wrongly. This todo only shortens the wait for a connection that is already listed.

## Scope

**In scope:**

- (a) A connection whose greeting or request cannot be parsed (a non-SOCKS5 greeting, an address sent as numbers) is listed as `an unreadable request` at once and leaves the silent set, so `settled()` does not wait for it (D139).
- (b) `refusedConnections` races its wait against the lost-page signal, so a crash during the wait is reported as a lost page, not as a refusal (D140).
- (c) `startSinkhole` throws a `RangeError` for a `settleMs` above 2^31-1 and for a value that is not finite or is negative (D141).

**Out of scope:** the extra tests that the B10f review proposed (a Chrome test for the callers that skip the wait, a test that the bound's timer is cleared, 15 to 20 forced-stall runs), which the owner declined (D142); the bound of 5 s (D118); the listing of a connection that closes silent (D119); the egress proxy (C8b to C8d).

## Target files

| File | Change |
|---|---|
| `packages/harness/src/sinkhole.ts` | a parse failure records `an unreadable request` for the connection and removes it from `silent`; `startSinkhole` checks `settleMs` |
| `packages/harness/src/in-chrome.ts` | `refusedConnections` takes the `lost` signal and races `settled()` against it |
| `packages/harness/test/sinkhole.test.ts` | the cases below |
| `docs/agents/commands.md` | one line, only if it describes the sinkhole's wait |

## Steps

- [x] Read B10f's record and `sinkhole.ts`. Find where `parseRequest` is called and what the sinkhole does today with `undefined`: it must keep waiting for more bytes while the bytes so far could still become a valid request, and give up only when they cannot.
- [x] Decide, in the code and in a comment, what "cannot be parsed" means: a first byte that is not the SOCKS5 version, a command or address type the sinkhole does not read, or a request that is complete but malformed. A short read is not unreadable; it is still silent.
- [x] On an unreadable request, set the connection's entry in `notPassedOn` to `an unreadable request`, remove it from `silent` and resolve the waiters if the set empties. Keep the socket handling as it is.
- [x] In `refusedConnections`, race `sinkhole.settled()` against `lost`. When `lost` fires first, stop waiting and let the caller's own lost-page error win; do not read the list as a refusal. Pass `lost` from the three callers.
- [x] In `startSinkhole`, throw `RangeError` when `settleMs` is greater than 2147483647, is `NaN` or infinite, or is below 0. The message names the option and the limit, and does not start a server. A `settleMs` of 0 stays valid.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A connection that sends `GET / HTTP/1.1` (not SOCKS5) and stays open | Listed as `an unreadable request` at once; `settled()` returns in well under `settleMs` |
| A SOCKS5 greeting, then a request with the address type for numbers that the sinkhole does not read | Listed as `an unreadable request`; `settled()` does not wait for it |
| A SOCKS5 greeting sent in two pieces, 100 ms apart | Not unreadable: the short read keeps the connection silent until the request arrives |
| An unreadable connection and a silent one that names itself during the wait | The unreadable one is listed; the other is not; the call returns when the other names itself |
| An unreadable connection that then closes | Listed once, as `an unreadable request` |
| The page is lost while `refusedConnections` waits | The caller sees the lost-page error, not a refusal |
| The page is lost after the wait ends | Unchanged: the refusals are read as before |
| `settleMs` of 2147483647 | Accepted |
| `settleMs` of 2147483648 | `RangeError`; nothing starts |
| `settleMs` of `NaN`, `Infinity`, `-1` | `RangeError` for each |
| `settleMs` of 0 | Accepted; `settled()` returns at once |

## Acceptance criteria

A connection that cannot be parsed appears in `notPassedOn()` as `an unreadable request` and does not hold up `settled()`. A page that crashes during `refusedConnections` is reported as lost. A `settleMs` that is too large, not finite or negative raises `RangeError` before the sinkhole listens. The existing sinkhole tests pass.

## Tests

Unit tests in `sinkhole.test.ts` with raw sockets, as in B10f's record: each case waits until `arrivals()` counts the connection before it calls `settled()`. Cases with a connection that should settle at once use a `settleMs` of 10000 ms and must finish in under 2 s. The `settleMs` cases check the bounds numerically: 2147483647 passes, 2147483648 throws, and so do `NaN`, `Infinity` and `-1`. The lost-page case uses a fake `lost` signal and a sinkhole with a silent connection, so no Chrome is launched. No other Chrome test is added (D142).

## Verification

```sh
pnpm -r run build
node --test packages/harness/test/sinkhole.test.ts
make ci
```

## Docs to update

`docs/agents/commands.md` if it describes the sinkhole. B10f's record already links here; on closing, note there that this todo settled its first three open items.

## Risks and open questions

- **What counts as unreadable.** A parser that gives up too early lists a slow but valid connection as refused. The tests with pieces 100 ms apart guard against that, and the todo asks for a short read to stay silent.
- **A listed connection fails the check either way.** Marking a connection unreadable changes how long the check waits, not whether it fails (D119).

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run on the diff and its findings fixed in a separate commit
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-07)

Three fixes are built as the todo says, with one addition the owner asked for after review: the loss message names earlier refusals. Two small points stay open.

- **Built, unreadable request (D139):** `sinkhole.ts` reads the bytes so far as a message, `INCOMPLETE` (more bytes could still make a valid message) or `UNREADABLE` (none could). A first byte that is not the SOCKS5 version, or an address type other than a name, is unreadable. The sinkhole lists an unreadable connection as `an unreadable request`, removes it from the silent set and ends the waits that held on it. Its socket stays open, as before, and later bytes are dropped.
- **Built, lost page (D140):** `refusedConnections(sinkhole, lost)` in `in-chrome.ts` waits through `unlessAborted(lost, sinkhole.settled())`, so a loss during the wait rejects with the loss. All three callers pass `lost`. The function is exported so that `sinkhole.test.ts` can test it without Chrome.
- **Built, `settleMs` (D141):** `startSinkhole` rejects with a `RangeError` for a value above 2^31-1, not finite or below 0, before it listens. 0 stays valid.
- **Tests:** 11 new cases in `sinkhole.test.ts` use raw sockets and a fake `lost` signal (32 in the file). They cover each row of the edge-case table, plus a request sent one byte at a time and a `settleMs` of 0 with a silent connection. No Chrome test was added (D142).
- **Deviations:** none from the todo. The todo does not say how to treat a command other than CONNECT with a name address. The sinkhole still parses and lists it by destination, because it was already out of the silent set.
- **Reviews:**
  - The first Opus review found no blocking bug. It led to four changes: `setNoDelay` so that the split tests split; byte-at-a-time and zero-wait tests; a `RangeError` test that fails clearly if a sinkhole starts; and corrections to three untrue comments.
  - A readability review, done as a cold read by one agent, named the read outcomes and callbacks, added braces on the guards and clarified test names. These changes sit in their own commit.
  - A second, independent Opus review found one real bug: the `RangeError` message printed `null` for `NaN` and infinity. We fixed it, and the test now checks the message.
  - The writing review of this record was a fresh agent's, not the author's.
- **Open:**
  - A page lost before `refusedConnections` runs reports the loss, because `unlessAborted` rejects at once on an aborted signal. The owner chose that the loss wins and that its message also names the refusals made before it, so the message ends `; refused before the loss: name:port`. Silent and unreadable entries are not named there, since the loss may have caused them.
  - The sinkhole does not close an unreadable connection, so a non-SOCKS5 client waits until it gives up.
  - The two lost-page tests stay in `sinkhole.test.ts`, as the owner chose.
- **make ci:** not run locally as a whole. `pnpm run check-code` and `sinkhole.test.ts` ran locally. The whole harness suite was stopped at the owner's request because the machine's load passed 500; GitHub runs it. GitHub's `code` job (full `make ci` with Bun) is the gate; the pull request says which run it was.

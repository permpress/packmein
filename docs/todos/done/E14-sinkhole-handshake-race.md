# E14: Find out whether a connection still in its handshake can read as refused by the harness sinkhole

> Research first. It decides whether the sinkhole counter in `packages/harness` needs a change, and so whether every offline-open score can be trusted under load.

| Field | Value |
|---|---|
| ID | `E14` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 9.1 and 9.2 (decision D102) |
| Depends on | B10 |
| ADRs | None |
| Branch | `docs/e14-sinkhole-handshake-race` |
| PR title | `docs(research): record E14 sinkhole handshake race results` |
| Size | S (a results page of about 80 lines; spike code stays on its branch) |
| PR | (this pull request) |

## Goal

Answer two questions. Under load, can the harness sinkhole report a connection that is still in its handshake as refused, so that a clean page fails with `the page asked for more than the local origins: a connection that named no destination`? And if it can, what must the sinkhole's counter do to stop it?

## Context

- [B10c](B10c-snapshot-walk-test-never-settles.md) found the failure in a CI run under load (`c1a/ci-run2-loadfail.out`, in the session scratch and not committed). Its record lists it as "a separate load failure" and says it "needs its own todo". The owner chose 'Yes, a small research todo (Recommended)' on 2026-12-06 (D102). B10c is done only once its pull request (#74) merges, so this todo does not depend on it.
- `packages/harness/src/sinkhole.ts`, `startSinkhole`: the server's connection handler adds the connection to `notPassedOn` with the text `a connection that named no destination` the moment the socket arrives. It deletes the entry only when `readRequest` has parsed the greeting and a request to connect to a named local origin. A connection that the browser has opened but not yet written to therefore reads as refused until its bytes arrive.
- `packages/harness/src/in-chrome.ts`: `navigate` waits for the load event and a quiet second (`fallQuiet` compares event and `arrivals()` counts), then `refusedConnections` throws if `notPassedOn()` is not empty. Chrome may open a connection ahead of use (a preconnect or a spare socket), and a loaded machine can delay the bytes of a connection that did arrive.
- `packages/harness/test/sinkhole.test.ts` covers a passed connection, a refused request and the `arrivals()` count. No test holds a connection open without bytes, or sends the greeting in pieces.
- Nothing here is measured yet. The text above is a reading of the code, not a result.

## Scope

**In scope:** throwaway code on `spike/e14-sinkhole-handshake-race` that drives the sinkhole with raw sockets and with the harness's isolated Chrome, under a controlled load, and a results page.

**Out of scope:** changing the sinkhole or its tests (a follow-up todo, if the result calls for one); the egress proxy of C8b to C8d; the step limits of B10c.

## Target files

| File | Change |
|---|---|
| `spikes/sinkhole-race/` on the spike branch | (new, never merged) raw-socket probes and a Chrome probe with a load generator |
| `docs/research/capture-engine/sinkhole-handshake-race.md` | (new) results |
| `docs/research/capture-engine/README.md` | add the page |

## Steps

- [x] Reproduce with raw sockets and no Chrome. Start `startSinkhole(['http://localhost:<port>'])`, open a TCP connection, send nothing, and call `notPassedOn()`: it should list the connection as naming no destination. Then send the greeting, then the request, in pieces with delays of 0, 10, 100 and 1000 ms, and record `notPassedOn()` and `arrivals()` after each piece.
- [x] Reproduce with Chrome. Open a clean local fixture page through `withIsolatedChrome` and the harness's open call 200 times at idle, then 200 times under a CPU load that keeps the machine at a load average of at least 2 times its core count (a generator on the spike branch). Count the runs that throw the `named no destination` error. Record Chrome's version, the load average per run and the machine.
- [x] Find which Chrome connections stay without a request: record for each failing run the time between a connection's arrival and its request, from a log line added to a copy of the sinkhole on the spike branch. Check whether Chrome's preconnect or spare sockets explain them.
- [x] Decide whether the entry at arrival is a fault or a deliberate choice. The comment in `sinkhole.ts` says it keeps "a connection that never names a destination" from being lost. Test that case: a connection that opens and never sends must still fail the check at the end of the session, but need not fail it while the handshake may still finish.
- [x] Spike a fix on the branch and run the 200-run load test again: count a connection as refused only after it has named a bad destination, or has stayed silent past a grace period measured in step 3, and keep the final check at session end strict. Record the failure count and what a silent connection now reports.
- [x] State what the counter should do and give the size of the follow-up change.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A connection that opens and sends nothing | Listed as `a connection that named no destination` at once (the current behaviour) |
| A greeting that arrives in pieces | Result per delay: listed or not at the check |
| A request that names a local origin, delayed 1000 ms | Result recorded; the entry is deleted when it arrives |
| A silent connection at the end of the session | Still reported, with the fix as well as without |
| A clean page, 200 runs at idle | The control: no failure expected |
| A clean page, 200 runs under load | Failure count recorded, with the load average per failing run |

## Spike branch plan

1. Branch `spike/e14-sinkhole-handshake-race` from `origin/main`, in its own worktree (`git worktree add -b spike/e14-sinkhole-handshake-race ../spike-e14 origin/main`). Never merged.
2. Commit 1: the raw-socket probes (no Chrome), printing one JSON line per check.
3. Commit 2: the Chrome probe and the load generator, with the 200-run loops.
4. Commit 3: the log line in a copy of the sinkhole and the timing run.
5. Commit 4: the fix spike and its second run. Push every commit; the docs branch cites the final commit hash.
6. The docs branch (`docs/e14-sinkhole-handshake-race`, its own worktree) adds the results page and the done todo.

Run the Chrome loops one at a time and not while the shared `make ci` queue is running, because the load they make would disturb other runs.

## Pass and fail criteria

- **Pass:** the failure reproduces, either on raw sockets (a connection listed before its request arrives, shown in every run) or in the Chrome loop under load (at least 1 failure in 200 runs, none at idle), and the fix spike brings the loaded count to 0 in 200 runs while a silent connection is still reported at session end.
- **Partly:** the raw sockets show the window but the Chrome loop does not fail in 200 loaded runs. The page then says the race is real in the code and rare in practice, with the failure rate bound (under 1 in 200), and recommends the fix only if the owner wants it.
- **Fail:** neither the raw sockets nor Chrome shows a connection read as refused before its bytes arrive, so the B10c failure has another cause. The page records the runs and lists the next suspect (a connection that Chrome opened and reset when it was killed, which `socket.on('error')` already handles).

## What the result changes

- The sinkhole counter in `packages/harness/src/sinkhole.ts`: on pass, a follow-up todo (to be written after the result, with the owner's consent) makes an entry count as refused only after a bad destination or a measured grace period; on partly, the counter stays and the page's rate is recorded; on fail, nothing changes.
- Every offline-open score: the sinkhole's list feeds `refusedConnections` in `in-chrome.ts` and the `notPassedOn` of `open-offline.ts`, so a spurious entry fails a correct file. The page states how many scores the race could have touched and whether any recorded failure was this one.
- The tests: a pass adds a sinkhole test that holds a connection open without bytes, in the follow-up.

## Acceptance criteria

The page states, per probe, the run counts, the load average and the outcome; says whether a connection in its handshake can read as refused; says what the counter should do; and lists what was not tested (other machines, Chrome versions other than the CI build, Firefox and WebKit, which the harness does not run behind this sinkhole).

## Tests

None in the repository.

## Verification

```sh
make check-docs
```

## Docs to update

`docs/research/capture-engine/README.md` index, the plan's section 9.1 row for E14 (record the result), and the B10c record's open item on the separate load failure (a link to the results page; never rewrite owner decisions).

## Risks and open questions

- A loaded run on a developer machine may not match the CI runner. The Chrome loop should also run once on the CI image through a workflow on the spike branch if the local loop shows no failure.
- The grace period is a time limit and adds the flakiness that the strict check avoids. The page should price it against the failure rate before recommending it.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both review rounds run (first on Opus, second independent, also Opus); findings and fixes in commit messages
- [x] `/write-readable-code` not run: no code reached `main`
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check-docs` green (and the code checks the routine sets for a docs-only branch)
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-06)

- **Built:** throwaway code on branch `spike/e14-sinkhole-handshake-race` (commit `57c0411`, pushed, never merged); [results](../../research/capture-engine/sinkhole-handshake-race.md).
- **Verdict:** partly. Raw sockets list a connection from arrival until its request is parsed, at every delay. Chrome opens three connections per page and the third carries no request, so the quiet check cannot wait for it. Across 1,120 natural runs on a three-resource page (loads of 6 to 376 on 8 cores, serial and up to 12 loops in parallel, with event-loop stalls), none failed. Holding each handshake back made a clean page fail with the CI message: `openChromeSession` failed 2 of 15 at 1.2 s and 15 of 15 at 2.5 s, `openLivePage` 15 of 15 at 4 s. A grace period failed 20 of 20 at 2.5 s (at 1 s it expired; at 3 s the strict end check listed the connection). A wait of up to 5 s before each check, and before the browser is killed, passed at 2.5 s (0 of 20) and 4 s (0 of 15), and still listed a silent connection. The fix ran 45 times, not 200, at loads of 20 to 34.
- **Recommended, and approved by the owner on 2026-12-06 (D117):** make the sinkhole's check wait for silent open connections, up to a bound; [B10f](../ready/B10f-sinkhole-waits-for-silent-connections.md) is written and approved; it keeps `notPassedOn()` synchronous and adds a `settled()` wait before each check and before the kill. The failure only ever errs toward a false failure.
- **Deviations:** the idle control was never idle (load 5.7 at its quietest); the load generator was written and not used, as other sessions kept the load above 16; no workflow ran on the spike branch for the CI image (it spends Actions minutes). The todo's first fix, a grace period, was tested and does not work. The CI failures are consistent with the mechanism; their load during the failing tests was not recorded.
- **Not tested:** natural reproduction (the CI failures are explained by the mechanism, not reproduced; no CI log has timings), the CI image, other pages, frames and WebSockets, other Chrome versions, Linux, Firefox and WebKit, and delays that hit only the third connection.
- **CI note:** this branch is docs only. Per the owner's instruction for this run, no `make ci` was queued, because the machine was loaded above 100 with other runs; `pnpm run check-code`, `make check-docs` and GitHub's checks were the gate.
- **Reviews:** `/write-readable-code` not run, as no code reached `main`. See the pull request for the two Opus reviews and the `writing-review` status.
- **Still open:** nothing from this record.

### Later decisions (2026-12-06)

- D117: 'Approve (Recommended)'. B10f is approved and an agent builds it.
- D118: '5 s (Recommended)'. The bound of the wait.
- D119: 'Yes, stays listed (Recommended)'. A connection that Chrome closes silent stays listed.
- D120: 'Yes, skip it (Recommended)'. Callers that discard the list skip the wait; B10f's steps say so.
- D121: 'No, not now (Recommended)'. No workflow on a spike branch tries the CI image for now.

# A connection still in its handshake reads as refused, but in these runs only handshakes held back 1.2 seconds or more showed it

> Recommended, and approved by the owner on 2026-12-06 (D117 to D121): the sinkhole waits, up to a bound, for silent connections before each check. See [B10f](../../todos/ready/B10f-sinkhole-waits-for-silent-connections.md).

**As of December 2026.** Experiment E14 asked whether the harness sinkhole can list a connection that is still in its SOCKS5 handshake as refused. A clean page would then fail with `a connection that named no destination`. It also asked what the counter must do to stop that ([D102](../../plans/packmein-v1.md)). Code is in `spikes/sinkhole-race/` on branch [`spike/e14-sinkhole-handshake-race`](https://github.com/permpress/packmein/tree/spike/e14-sinkhole-handshake-race/spikes/sinkhole-race) (commit `57c0411`), which is never merged. The switches that change the sinkhole sit in `packages/harness/src/` on that branch. Raw output was kept in a scratch folder and is not committed.

## The verdict is "partly": the race is real in the code and shows with a slow handshake, but 1,120 natural runs never hit it

Pass needs the race to show on raw sockets or in the Chrome loop, and a fix that brings the loaded failure count to 0 in 200 runs. Raw sockets showed the window, but the Chrome loop failed 0 times in 1,120 natural runs, and the fix ran 45 times, not 200, under load. So pass is not met and partly applies. Partly says the counter stays unless the owner wants the fix; the recommendation below goes further, for the owner to decide. Two results carry the weight. Raw sockets list a silent connection from arrival until its request is parsed, at every delay tried. And a handshake held back by 1.2 s or more can make a clean page fail with the message of the CI failures: 2 of 15 runs at 1.2 s and 15 of 15 at 2.5 s (the spike pauses each socket inside the sinkhole to model a slow Chrome). The CI failures are consistent with this mechanism, but no CI log recorded handshake timings, so the page cannot show that a handshake that slow occurred in them.

| Probe | Runs | Machine load (1 minute average, 8 cores) | Failures |
|---|---|---|---|
| Raw sockets, 5 shapes at delays of 0, 10, 100 and 1000 ms | 20 | not recorded | A connection is listed from arrival until its request is parsed, in all 20 |
| Chrome, `openChromeSession`, serial | 200 | 5.7 to 71, median 9.5 | 0 |
| Chrome, `openChromeSession`, serial | 200 | 22 to 376, median 116 | 0 |
| Chrome, `openLivePage`, 6 loops in parallel | 240 | 78 to 198 | 0 |
| Chrome, both paths, event loop blocked 1.5 s at a random moment | 240 | 126 to 216 | 0 |
| Chrome, both paths, 12 loops in parallel | 240 | 73 to 362 | 0 |
| Chrome, handshake held back 0.3 s to 4 s (below) | 15 to 20 each | 15 to 126 | 0 to 15 of each batch |

The "idle" control was never idle. Other sessions kept the load at 6 or more at its start and above 70 at its end, so it counts as a low-load run. The page counts load as machine-wide and sampled at each run's start. The natural runs total 1,120 with no failure, which bounds the rate on this fixture below about 1 in 370 (the rule of three at 95%).

## The setup used the harness's own entry points on a three-resource page

Versions: Apple M1 Pro with 8 cores, macOS 27.0.1, Node 24.19.0, Google Chrome 158.0.8127.108 headless through `withIsolatedChrome`. A local server gave one page with a stylesheet, a script and an image, and the sinkhole named that origin. Two entry points ran: `openChromeSession` with one `evaluate` and `close` (the path of `in-chrome.ts`), and `openLivePage` (the path of `watchIsolated`, which reads the list after the browser is killed). The switches on the spike branch, set by environment variables, log arrival and request times, hold a connection's bytes back by a fixed delay, and select a fix.

```sh
node spikes/sinkhole-race/raw.ts
SINKHOLE_LOG=out.log node spikes/sinkhole-race/chrome.ts <label> <runs> session|live
SINKHOLE_DELAY_MS=2500 SINKHOLE_VARIANT=settle node spikes/sinkhole-race/chrome.ts x 20 session
```

A load generator (`load.ts`) is on the branch. It was not used, because other sessions kept the load above twice the core count (16) during every loaded run.

## Raw sockets show the window by construction, for every delay

A connection is listed as `a connection that named no destination` the moment it arrives and stays listed until its request names a local origin. Silent, greeting in one piece, greeting byte by byte, request in two halves and a refused destination all behaved so at delays of 0, 10, 100 and 1000 ms. The entry cleared only after the full request arrived (the middle three) or turned into `127.0.0.1:1` (the refused one). A connection that never sends is still listed after 1.5 s. This is the behaviour the todo expected, and the comment in `sinkhole.ts` states it as deliberate.

## Chrome opens three connections per page, and the third carries no HTTP request

In every run of the six natural logs (1,120 runs) the sinkhole saw exactly 3 connections. In two runs where the fixture server logged its sockets, it saw HTTP requests on 2 of them: one for the document, stylesheet, script and icon, one for the image. That socket log was not kept. Chrome opened the third ahead of use and sent no HTTP request over it. It still performs the SOCKS handshake, so it names its destination, but no later event from the page depends on it. That is why `fallQuiet` cannot wait for it: the quiet check counts arrivals and DevTools events, and a handshake that is merely slow produces neither.

Natural handshakes were fast. Time from arrival to request had a median of 2 to 3 ms and a 99th percentile under 40 ms, except 88 ms in the 12-loop run. The maximum was 279 ms (12 loops), with 119 ms in the serial loaded run at a load of about 33, apart from one 1,507 ms wait in the run where the event loop was blocked for 1.5 s on purpose.

## A handshake slower than about 1.2 seconds fails `openChromeSession`, and one of 4 seconds fails both paths

Holding each connection's bytes back by a fixed delay models a slow Chrome side; the stall probe above models a starved sinkhole and did not fail. Under the delay the third connection arrives once the first two finish their handshakes. It counts as an arrival, the next quiet second ends before its own delay does, and the check lists it. The failure count rose with the delay.

| Delay of each handshake | `openChromeSession` failures | `openLivePage` failures |
|---|---|---|
| 300 ms | 0 of 15 | 0 of 15 |
| 600, 900, 1100 ms | 0 of 20 each | not run |
| 1200 ms | 2 of 15 | 0 of 15 |
| 1500 ms | 1 of 20 | not run |
| 2000 ms | 2 of 20 | not run |
| 2500 ms | 15 of 15 | 0 of 15 |
| 4000 ms | not run | 15 of 15 |

The counts are not monotonic at 1.2 to 2 s, because the failure depends on where the third connection's arrival falls against the quiet second, and because load varied. The 1.2 s and 2.5 s batches ran at loads of about 79 to 126. The 0.6 to 2 s and 4 s batches ran at about 15 to 57. `openLivePage` held up to 2.5 s, probably because its later steps (frame tree, snapshot) take time before the browser is killed, and failed at 4 s. The spike's slow handshakes hit every connection, so the result shows that a handshake slower than the quiet second reaches the check on both paths. It does not show how often a real run gets one.

The failures in earlier CI logs reached both paths: `in-chrome.ts` (a snapshot test in B9j and one in the C1a run) and `open-live.ts` (`reference.test.ts` in B9j and two tests in the E9 run). All five happened in `make ci` runs. The logs record the load only at the start of the run (53 and 77 for the two B9j runs, 2 for the C1a run, none for E9), so the load during the failing tests is unknown. One E9 failure was a frames page, not this fixture's shape. The direction is always a false failure. The sinkhole never passes a connection it should refuse, so no score can pass wrongly because of the race. Counting by name, 10 test files and 2 helpers call these entry points; counting every file that imports a module that reaches the sinkhole gives 23. Callers that discard the list cannot fail on it.

## A grace period fails, at 1 s because it expires and at 3 s because the end check stays strict, and a bounded wait does not

The todo's first fix counts a silent connection only after a grace period and keeps the session-end check strict. With a grace of 1,000 ms and of 3,000 ms and a 2,500 ms handshake, `openChromeSession` still failed 20 of 20 each. With 1,000 ms the open check listed the connection at an age of about 2.0 s, past the grace. With 3,000 ms the open check passed, but the strict check at session end listed the connection, which had not yet named itself when the session closed. A grace period that spares the end check would stop reporting a silent connection at the end, which the edge-case table forbids.

The variant that works waits instead of timing the entry. Before each check, and before the browser is killed, the sinkhole waits until no open connection is silent, for at most a bound of 5 s. Then it lists what remains. A connection that names itself during the wait leaves the list. A silent connection that stays open past the bound, or that the browser closed without sending, is still listed. Results at a 2,500 ms handshake: `openChromeSession` 0 of 20; at 4,000 ms, `openLivePage` 0 of 15. At a 7,000 ms handshake, above the bound, `openChromeSession` failed 1 of 10 (the other 9 passed). In the failing run the connection was 1.2 s old when the wait began and needed 5.8 s more, over the bound, which counts from the check and not from arrival; in the other nine the wait outlasted the handshake. A raw-socket probe of the spike's wait confirmed that a silent connection is reported after it and that a connection that names itself 300 ms into it is not; that output was not kept. The wait costs nothing when no connection is silent, and a bound of 5 s costs a failing run up to 5 s more. Callers that never read the list, such as the state and pixel readers, would pay the same wait and could skip it.

## Recommendation (opinion; the owner approved it on 2026-12-06)

Make the sinkhole's check wait for silent open connections, for at most a bound, instead of timing entries. Keep a connection that was closed silent, or is still silent at the bound, in the list, so that `a connection that named no destination` keeps its meaning. Keep `notPassedOn()` synchronous and add a wait, `settled`. Call the wait before each check and, in `watchIsolated` and the engines' path, before the browser is killed or closed, because the kill closes the connection and leaves it silent for good. Read the list after the kill, as now, so that a connection made after the wait is still reported. The change is about 40 lines in `sinkhole.ts`, `in-chrome.ts`, `open-offline.ts` and `open-offline-engines.ts`, plus tests that hold a connection open without bytes. [B10f](../../todos/ready/B10f-sinkhole-waits-for-silent-connections.md) states the change and the tests. The 5 s bound is a proposal: it is about 18 times the slowest natural handshake outside the deliberate 1.5 s stall (279 ms), over 3 times that stall (1,507 ms), and below the time limit of a session. The bound adds its own time limit: a handshake longer than 5 s can still fail, as 1 of 10 did at 7 s.

## Not tested

- Natural reproduction: no failure in 1,120 runs, so the rate is bounded below about 1 in 370 on this fixture, not measured, and the CI failures are explained by a mechanism, not reproduced. A full `make ci` run under the same load with the log switch on was not run.
- The fix at scale: 45 runs, at loads of 20 to 34, not 200. Its five batches ran at the same time, so part of that load was their own. Its event-driven form (the spike polls every 10 ms) and a connection that arrives between the wait and the kill are untested, as is `checkInChrome`, the path that feeds offline-open scores. The spike's raw wait probe and the fixture socket log kept no output.
- The CI image: no workflow ran on the spike branch (it spends Actions minutes, and the owner's yes was not asked for).
- Other pages: one fixture with three resources. Frames, WebSockets and service workers open more connections.
- Chrome versions other than 158.0.8127.108, other machines, Linux, Firefox and WebKit. The engines' own path in `open-offline-engines.ts` was not run.
- Handshake delays that hit only the third connection, and delays between 2.5 s and 4 s for `openLivePage`.
- A Chrome killed while its handshake is half done at a moment the test chose.

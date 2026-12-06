# A connection still in its handshake reads as refused, but only a handshake slower than one second shows it

> Recommended, awaiting the owner: the sinkhole waits, up to a bound, for silent connections before each check. See [B10f](../../todos/ready/B10f-sinkhole-waits-for-silent-connections.md).

**As of December 2026.** Experiment E14 asked whether the harness sinkhole can list a connection that is still in its SOCKS5 handshake as refused, so that a clean page fails with `a connection that named no destination`, and what the sinkhole's counter must do to stop it ([D102](../../plans/packmein-v1.md)). Code is in `spikes/sinkhole-race/` on branch [`spike/e14-sinkhole-handshake-race`](https://github.com/permpress/packmein/tree/spike/e14-sinkhole-handshake-race/spikes/sinkhole-race) (commit `57c0411`), which is never merged. The switches that change the sinkhole sit in `packages/harness/src/` on that branch. Raw output was kept in a scratch folder and is not committed.

## The verdict is "partly": the race is real in the code and shows with a slow handshake, but 1,120 natural runs never hit it

The pass condition asked for at least 1 failure in 200 loaded Chrome runs and none at idle. Natural runs gave none, so the condition is not met. Two other results carry the weight. Raw sockets list a silent connection from arrival until its request is parsed, at every delay tried. And a handshake that Chrome's side or the sinkhole delays by one to two seconds or more makes a clean page fail with the exact message of the CI failures. The CI failures are therefore explained by this mechanism, but the page cannot show that a handshake that slow occurred in them: no CI log recorded timings.

| Probe | Runs | Machine load (1 minute average, 8 cores) | Failures |
|---|---|---|---|
| Raw sockets, 5 shapes at delays of 0, 10, 100 and 1000 ms | 20 | 5 to 70 | A connection is listed from arrival until its request is parsed, in all 20 |
| Chrome, `openChromeSession`, serial | 200 | 5.7 to 71, median 9.5 | 0 |
| Chrome, `openChromeSession`, serial | 200 | 22 to 376, median 116 | 0 |
| Chrome, `openLivePage`, 6 loops in parallel | 240 | 78 to 198 | 0 |
| Chrome, both paths, event loop blocked 1.5 s at a random moment | 240 | 126 to 216 | 0 |
| Chrome, both paths, 12 loops in parallel | 240 | 73 to 362 | 0 |
| Chrome, handshake held back 1.2 s to 2.5 s (below) | 15 to 20 each | 26 to 126 | 1 to 15 of each batch |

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

A connection is listed as `a connection that named no destination` the moment it arrives and stays listed until its request names a local origin. Silent, greeting in one piece, greeting byte by byte, request in two halves and a refused destination all behaved so at delays of 0, 10, 100 and 1000 ms. The entry cleared only after the full request arrived (the first three) or turned into `127.0.0.1:1` (the refused one). A connection that never sends is still listed after 1.5 s. This is the behaviour the todo expected, and the comment in `sinkhole.ts` states it as deliberate.

## Chrome opens three connections per page, and the third carries no request

In every run of four logs (800 runs) the sinkhole saw exactly 3 connections. In two runs where the fixture server logged its sockets, it saw requests on 2 of them: one for the document, stylesheet and script, one for the image. Chrome opened the third ahead of use and sent nothing over it. It still performs the SOCKS handshake, so it names its destination, but no later event from the page depends on it. That is why `fallQuiet` cannot wait for it: the quiet check counts arrivals and DevTools events, and a handshake that is merely slow produces neither.

Natural handshakes were fast. Time from arrival to request had a median of 2 to 4 ms and a 99th percentile under 40 ms in the 800 runs. The maximum was 119 ms at a load of about 300, apart from one 1,507 ms wait in the run where the event loop was blocked for 1.5 s on purpose.

## A handshake slower than about one second fails the check, on both paths

Holding each connection's bytes back by a fixed delay models a starved Chrome or a starved sinkhole process. On `openChromeSession` the third connection arrives just after the first two, the quiet second passes without a count change, and the check lists the connection. The failure count rose with the delay.

| Delay of each handshake | `openChromeSession` failures | `openLivePage` failures |
|---|---|---|
| 300 ms | 0 of 15 | 0 of 15 |
| 600, 900, 1100 ms | 0 of 20 each | not run |
| 1200 ms | 2 of 15 | 0 of 15 |
| 1500 ms | 1 of 20 | not run |
| 2000 ms | 2 of 20 | not run |
| 2500 ms | 15 of 15 | 0 of 15 |
| 4000 ms | not run | 15 of 15 |

The counts are not monotonic at 1.2 to 2 s, because the failure depends on where the third connection's arrival falls against the quiet second. `openLivePage` held up to 2.5 s, probably because its later steps (frame tree, snapshot) take time before the browser is killed, and failed at 4 s. The spike's slow handshakes hit every connection, so the result shows that a handshake slower than the quiet second reaches the check on both paths. It does not show how often a real run gets one.

The failures in earlier CI logs reached both paths: `in-chrome.ts` (a snapshot test in B9j and one in the C1a run) and `open-live.ts` (`reference.test.ts` in B9j and two tests in the E9 run). All five happened in `make ci` runs at a load of several hundred. The direction is always a false failure. The sinkhole never passes a connection it should refuse, so no score can pass wrongly because of the race. Sixteen test files call one of these entry points and could meet it.

## A grace period fails because the final check stays strict, and a bounded wait does not

The todo's first fix counts a silent connection only after a grace period and keeps the session-end check strict. With a grace of 1,000 ms and of 3,000 ms and a 2,500 ms handshake, `openChromeSession` still failed 20 of 20 each. The age at the check was 2.0 s, under the 3 s grace, but the strict check at session end lists the connection, which has not yet named itself when the session closes. A grace period that spares the end check would stop reporting a silent connection at the end, which the edge-case table forbids.

The variant that works waits instead of timing the entry. Before each check, and before the browser is killed, the sinkhole waits until no open connection is silent, for at most a bound of 5 s. Then it lists what remains. A connection that names itself during the wait leaves the list. A silent connection that stays open past the bound, or that the browser closed without sending, is still listed. Results at a 2,500 ms handshake: `openChromeSession` 0 of 20; at 4,000 ms, `openLivePage` 0 of 15. At a 7,000 ms handshake, above the bound, `openChromeSession` failed 1 of 10 (the other 9 passed; why was not examined). Raw sockets confirmed that a silent connection is reported after the wait and that a connection that names itself 300 ms into the wait is not. The wait costs nothing when no connection is silent, and a bound of 5 s costs a failing run up to 5 s more.

## Recommendation (opinion, awaiting the owner)

Make the sinkhole's check wait for silent open connections, for at most a bound, instead of timing entries. Keep a connection that was closed silent, or is still silent at the bound, in the list, so that `a connection that named no destination` keeps its meaning. Call the wait before each check and, in `watchIsolated`, before the browser is killed, because the kill closes the connection and leaves it silent for good. The change is about 40 lines in `sinkhole.ts`, `in-chrome.ts`, `open-offline.ts` and `open-offline-engines.ts`, plus tests that hold a connection open without bytes. [B10f](../../todos/ready/B10f-sinkhole-waits-for-silent-connections.md) states the change and the tests. The 5 s bound is a proposal: it is about 40 times the slowest natural handshake and below the time limit of a session. Waiting adds a time limit and so a little of the flakiness the strict check avoids, but only for a run that has a silent connection, which is a failing run already.

## Not tested

- Natural reproduction: no failure in 1,120 runs, so the rate is bounded below about 1 in 370 on this fixture, not measured, and the CI failures are explained by a mechanism, not reproduced. A full `make ci` run under the same load with the log switch on was not run.
- The CI image: no workflow ran on the spike branch (it spends Actions minutes, and the owner's yes was not asked for).
- Other pages: one fixture with three resources. Frames, WebSockets and service workers open more connections.
- Chrome versions other than 158.0.8127.108, other machines, Linux, Firefox and WebKit. The engines' own path in `open-offline-engines.ts` was not run.
- Handshake delays that hit only the third connection, and delays between 2.5 s and 4 s for `openLivePage`.
- A Chrome killed while its handshake is half done at a moment the test chose.

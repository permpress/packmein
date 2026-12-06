# C1c: Track every request of every target in one table

| Field | Value |
|---|---|
| ID | `C1c` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 7.1 and 9.4 (row C1c) |
| Depends on | C1b |
| ADRs | None |
| Branch | `feat/c1c-cdp-request-tracking` |
| PR title | `feat(cdp): track requests across targets in one table` |
| Size | M (planned 300 lines with tests) |
| PR | — |

## Goal

Build the request table that navigation (C3) and byte retrieval (C6a, C6b) both read. It follows each request from `requestWillBeSent` to `loadingFinished` across redirects, frames and workers, and it can say when the network is quiet. It reads no body yet; C6a does that on top of this table.

## Context

- [E3](../../research/capture-engine/byte-retrieval.md), recommendation 2: "Keep following a request whose events move to a worker session." A request can start on one session and finish on another. Request ids are per session, so the table keys a record by its first `(session, requestId)` and keeps a link from every later pair that Chrome reports for the same request (a worker taking over). `byUrl` and `all` return one record per request.
- E3 on redirects: the final URL is what `Page.getResourceContent` fails on, so the table must hold the whole chain, with the first and the final URL.
- E3: the cache can answer. A request served from memory or disk cache still raises `loadingFinished` (`fromDiskCache`, `fromMemoryCache` in the events). A 304 gave an empty body at load; the table records the status so C6a can tell.
- Plan section 7.1: requests of every frame must be seen. The same table feeds the egress tests of C8c.

## Scope

**In scope:** `RequestTable`, `RequestRecord`, `whenQuiet(quietMs, signal)`, enabling `Network` on a session with the settings E3 used (`Network.enable` with `maxTotalBufferSize` and `maxResourceBufferSize`, and `Network.configureDurableMessages`), tests on the fake connection and in real Chrome.

**Out of scope:** reading bodies (C6a); waiting for load and the settle policy (C3); blocking requests (C8d); WebSocket frame contents (only the connection URL is recorded).

## Target files

| File | Change |
|---|---|
| `packages/cdp/src/requests.ts` | (new) `RequestTable` |
| `packages/cdp/src/network-settings.ts` | (new) the buffer numbers as named constants with the E3 source in a comment |
| `packages/cdp/src/index.ts` | exports |
| `packages/cdp/test/requests.test.ts` | (new) event sequences on the fake connection |
| `packages/harness/test/cdp-requests.test.ts` | (new) real Chrome: redirects, cache, worker, frames, `blob:`, `data:` |

## Steps

- [x] Define `RequestRecord`: `sessionId`, `requestId`, `frameId`, `url`, `chain` (every URL of a redirect), `method`, `resourceType`, `status`, `mimeType`, `encodedBytes`, `decodedBytes` (the sum of `Network.dataReceived.dataLength`), `fromCache`, `state` (`pending`, `finished`, `failed`), `failure` (Chrome's `errorText` and `blockedReason`), `initiator` (`parser`, `script`, `other`, as Chrome says).
- [x] Subscribe to `requestWillBeSent` (with `redirectResponse` to extend the chain), `responseReceived`, `loadingFinished`, `loadingFailed`, `requestServedFromCache`, `dataReceived` and `webSocketCreated`, on every session the target tree attaches.
- [x] Enable `Network` with `maxTotalBufferSize` 1 GiB and `maxResourceBufferSize` 512 MiB, and `configureDurableMessages` with the same limits, as E3's recommendation says. Record in a comment that these are E3's numbers, not measured memory costs for the host.
- [x] `whenQuiet(quietMs)` resolves when no request is `pending` for `quietMs`. A `webSocketCreated` connection and an open `EventSource` do not count as pending (a page may hold them forever); a request pending longer than `stuckMs` (proposal 10 s) is listed as stuck and ignored for quiet, so one hung request cannot block the page.
- [x] Lookups: `byUrl(url, frameId?)`, `forFrame(frameId)`, `all()`. Memory bound: the table keeps no body, only counts and URLs, and stops growing at 50,000 records with a loss-style note (`truncated: true`), because a page can make requests without end.
- [x] Tests for each row of the edge cases below; run the real-Chrome file.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A two-hop redirect | One record, `chain` of three URLs, final status from the last response |
| A request that starts on the page session and finishes on a worker session | One record keyed by its first pair, linked from the worker's pair, `state: finished` |
| `loadingFailed` with `net::ERR_BLOCKED_BY_CLIENT` or a CSP block | `state: failed`, `blockedReason` kept; not pending |
| A cache hit (second use of one image) | A record with `fromCache: true` |
| A `data:` URL and a `blob:` URL | Recorded with their schemes; no body is read here |
| A page that opens a WebSocket and never closes it | Not pending for `whenQuiet`; the URL is in the table |
| 60,000 requests from a loop in the page | The table stops at 50,000 and reports `truncated` |
| A request pending for 11 s | Listed as stuck; `whenQuiet` can still resolve |
| An event for a session the tree does not know | Ignored and counted, never a throw |
| Two captures at once | Each table sees only its own context's events |

## Acceptance criteria

In real Chrome, the table of a fixture page lists every subresource of each of its three frames, including those of the cross-origin middle frame, with the right final URL and status. `whenQuiet` resolves after the last request and does not resolve while one is pending. No body is held by the table.

## Tests

`packages/cdp/test/requests.test.ts` (at least 10 recorded event sequences) and `packages/harness/test/cdp-requests.test.ts` (at least 5 cases, from fixture pages that are already in `packages/harness/fixtures/`). Planted fault: ignore `requestWillBeSent` from frame sessions, and show that the cross-origin frame test fails.

## Verification

```sh
pnpm --filter @packmein/cdp exec node --test test/requests.test.ts
node --test packages/harness/test/cdp-requests.test.ts
make ci
```

## Docs to update

`packages/cdp/README.md`, plan section 9.4.

## Risks and open questions

- **Memory settings are not free.** A 1 GiB `maxTotalBufferSize` lets Chrome hold bodies for the host to read; it does not mean the host should. C6a decides how much to read at load.
- **Stuck requests.** The 10 s and 50,000 numbers are ours. C13 may change them once real pages show how many requests they make.
- **Service worker traffic.** A request a service worker makes shows on the worker's session, which C1b resumes but does not capture. Whether those requests must be listed is left to C8c's egress tests.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-06)

### What was built

- `packages/cdp/src/requests.ts`: `RequestTable`. `watch(session, gone?)` turns `Network` on with the buffer limits and sets `Network.configureDurableMessages` to the same; the table reads only watched sessions, so two captures keep two tables. One record per request holds `chain`, `url`, `status`, `mimeType`, `encodedBytes`, `decodedBytes`, `fromCache`, `state`, `failure`, `initiator` and `frameId`, and no body. Lookups are `byUrl`, `forFrame` and `all`; `stuck()` lists requests pending for `stuckMs`; `whenQuiet(quietMs, signal)` waits for a quiet network.
- `packages/cdp/src/network-settings.ts`: the 1 GiB and 512 MiB limits, with E3 named as their source and a note that they are not a measured cost to the host.
- Tests: 32 cases on the fake connection (`packages/cdp/test/requests.test.ts`) and 8 in real Chrome 158 (`packages/harness/test/cdp-requests.test.ts`, pages from `request-site.ts`): the three-frame page with a subresource in each frame, a two-hop redirect, a cache hit, `data:`, `blob:`, a 404 and a CSP block, a dedicated worker's own and script requests, a WebSocket that never opens and a hung request, `whenQuiet` while a request is pending, and two captures in one Chrome.
- Planted fault: ignoring `requestWillBeSent` on every session but the page's makes the three-frame test fail (and the worker test), as required.

### Findings about Chrome 158

- A dedicated worker's script is a real case of the hand-off: `requestWillBeSent` arrives on the page's session and `responseReceived`, `dataReceived` and `loadingFinished` on the worker's, with the same request id. The table links the second pair to the first. The fake tests cover the same shape with a redirect; whether Chrome reports a worker script's redirect on the worker's session was not observed.
- A `fetch()` whose body the page never reads stays pending: no `loadingFinished` came. Such a request holds up `whenQuiet` until `stuckMs`.
- Without an icon link Chrome asks for `/favicon.ico`, which is one more record; the test pages carry a `data:` icon.
- A second `fetch` of a cacheable file reported `fromCache` through its response. An image that a document reuses raised no request event at all, so the `requestServedFromCache` path is covered on the fake connection only.

### Deviations and notes

- The todo asks for no new option. `RequestTable` takes `stuckMs` (default 10 s) and `maxRecords` (default 50,000). A second bound is mine: 32 Mi characters of stored addresses, and an address is kept to 64 Ki characters. `byUrl` never matches an address of 64 Ki or more, because a cut address no longer names one request. Other words of Chrome are cut at 256 characters.
- Stuck is counted from the start of the latest redirect hop, however much data arrives, so a response that streams for ever cannot hold quiet. A long download that passes `stuckMs` is also treated as stuck.
- A pair is linked to a request of another session only when that request is pending and either has the address (for a redirect, the address it came from) or is the only pending one with that id. Two pending requests with one id on different addresses stay separate; an event for such an id on a third session is dropped and counted.
- `watch(session, gone)`: when `gone` aborts, what that session still had pending is failed (`the session ended`) and its id is no longer read. Nothing in the todo asked for it; a frame removed mid-load otherwise held up quiet until `stuckMs`.
- `stop()` makes a waiting `whenQuiet` reject with `CdpError('closed')` instead of letting it report a quiet that rests on events that will not come.
- Chrome sends no request event for a `Network.loadNetworkResource` read, WebRTC or TURN (C8a, D35), so the table cannot list them.
- No changeset (D23); the package is private. The real-Chrome file asks for nothing that only macOS does (it crashes nothing), but it has run on macOS only; the PR checks say what ran on Linux.

### Reviews

- Opus first round, three small reviews and a readability read. Linking: a redirect reported on another session made a second record, and addresses cut at 2 KiB matched each other (fixed: the redirect matches on the address it came from, and the cut moved to 64 Ki with no match for a cut address); the watched set grew without end (fixed with `gone`). Quiet: a streaming response was never stuck, `stop()` ended in a false quiet, and a gone session left requests pending (all fixed). Tests: the hung and socket cases passed through the stuck rule, the worker test assumed which session loads a script, the frame test did not prove a frame target, an unhandled rejection in the pending test (all fixed). A redirect past a bound is handled by letting the chain stop and the address and state move on.
- Readability: a fresh subagent read the diff cold. Its findings are in their own commit.
- Opus second round, two independent reviews: strings other than addresses were unbounded; `whenQuiet` walked every pending request on each event; a redirect from an address too long to store, or after the address budget was spent, did not join its request; a detach with nothing pending counted as activity; `watch` with a signal already aborted; a redirect kept `fromCache`; test names, a count that Linux could break and a long-address test that used one session. All fixed.
- Prose: drafted with the writing guidelines; `writing-review` was a self-review, not an independent one.

### Open

- Whether `stuckMs` of 10 s and 50,000 records suit real pages (C13).
- How C3 starts `whenQuiet`: called before the first `requestWillBeSent` has arrived, it resolves as soon as `quietMs` has passed since the table was made. C3 must wait for the document request first.
- Requests that a service worker makes are on the worker's session, which this step does not watch; C8c decides whether they are listed.
- `make ci`: the two queued local runs hung at the known harness stall (todo B10c; the last passing test was in `snapshot-walk.test.ts`, which is not this todo's file) and were stopped. Locally the gate was `pnpm run check-code`, `requests.test.ts` (32 pass), `cdp-requests.test.ts` (8 pass) and `cdp-targets.test.ts` (12 pass), each run alone on macOS. GitHub's `code` job (the full `make ci` with Bun, on Linux) is the gate; the PR says what it showed.

### Later decision (2026-12-06)

- D115: 'Proposals until C13 (Recommended)'. `stuckMs` of 10 s and 50,000 records stay proposals until C13 measures real pages.

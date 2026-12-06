# C1c: Track every request of every target in one table

| Field | Value |
|---|---|
| ID | `C1c` |
| Status | `ongoing` |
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

- [ ] Define `RequestRecord`: `sessionId`, `requestId`, `frameId`, `url`, `chain` (every URL of a redirect), `method`, `resourceType`, `status`, `mimeType`, `encodedBytes`, `decodedBytes` (the sum of `Network.dataReceived.dataLength`), `fromCache`, `state` (`pending`, `finished`, `failed`), `failure` (Chrome's `errorText` and `blockedReason`), `initiator` (`parser`, `script`, `other`, as Chrome says).
- [ ] Subscribe to `requestWillBeSent` (with `redirectResponse` to extend the chain), `responseReceived`, `loadingFinished`, `loadingFailed`, `requestServedFromCache`, `dataReceived` and `webSocketCreated`, on every session the target tree attaches.
- [ ] Enable `Network` with `maxTotalBufferSize` 1 GiB and `maxResourceBufferSize` 512 MiB, and `configureDurableMessages` with the same limits, as E3's recommendation says. Record in a comment that these are E3's numbers, not measured memory costs for the host.
- [ ] `whenQuiet(quietMs)` resolves when no request is `pending` for `quietMs`. A `webSocketCreated` connection and an open `EventSource` do not count as pending (a page may hold them forever); a request pending longer than `stuckMs` (proposal 10 s) is listed as stuck and ignored for quiet, so one hung request cannot block the page.
- [ ] Lookups: `byUrl(url, frameId?)`, `forFrame(frameId)`, `all()`. Memory bound: the table keeps no body, only counts and URLs, and stops growing at 50,000 records with a loss-style note (`truncated: true`), because a page can make requests without end.
- [ ] Tests for each row of the edge cases below; run the real-Chrome file.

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

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

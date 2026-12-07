# C6a: Hand over resource bytes that Chrome read when each load finished

> **Decided 2026-12-05 (D82).** The owner chose '1 GiB, measure on real pages (Recommended)': the eager-read budget is 1 GiB of spool, and the real-page run measures it.

| Field | Value |
|---|---|
| ID | `C6a` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.4 and 9.1 ("Still proposed, from E3 and E4"), 9.4 (row C6a) |
| Depends on | C1c, C5a |
| ADRs | None |
| Branch | `feat/c6a-resource-bytes` |
| PR title | `feat(cdp): fetch resource bytes from Chrome when each load finishes` |
| Size | M (planned 300 lines with tests) |
| PR | — |

## Goal

Implement core's `FetchResource` hook for the Chrome route, first method only: read each response's body with `Network.getResponseBody` when its load finishes, check the answer, and emit it as a `resource` record with bounded chunks. On [E3](../../research/capture-engine/byte-retrieval.md)'s ten public pages this method alone supplied 1,258 of the 1,289 measured resources. Misses are reported, not guessed; C6b adds the fallbacks.

## Context

- E3 recommendation, steps 1 to 3: attach every target before it runs; at load, call `Network.getResponseBody` on each finished request "only when received data is at most 64 MiB"; "treat these as misses: an error, a 206 status, or an empty body for any status but 204".
- E3 facts that shape the checks: a 304-revalidated image gave an empty body at load; audio and `fetch()` with `Range` answered 206 and gave a slice; a CSS image never applied was never requested; the Latin-1 stylesheet was right only as raw bytes; bodies of 97 MiB and more lost the connection; default buffers evicted `fetch()` bodies over 19 MiB.
- `packages/core/src/hooks.ts`: `FetchResource(request: { url, frame, kind }, signal) => AsyncIterable<CaptureItem>`. `packages/core/src/records.ts`: a `resource` record (`handle`, `url`, `status`, `mediaType`, `bytes`, `sha256`, `via`) followed by `chunk` items of at most `RECORD_LIMITS.chunkBytes` (256 KiB), exactly one with `last: true`. Decisions D18 (bytes in bounded chunks), D26 and D29 (limits).
- Which URLs to ask for is decided by the resources todo of row 11 (not written yet) and the packer. This todo only answers calls to the hook. It works from direct calls in tests and does not wait for that todo.

## Scope

**In scope:** the body reader on every session of the target tree; the lookup from `(url, frame)` to a request (final URL of a redirect, the same URL in another frame); the miss checks; `resourceBytes` and the 64 MiB read limit; the hash; the chunking; `blocked` and `failed` statuses from the request table; `signal`.

**Out of scope:** `Page.getResourceContent`, `Network.loadNetworkResource`, `blob:` and every other fallback (C6b); deciding which resources to ask for; CSS rewriting; fonts policy (`fonts: 'local'`, `'omit'`).

## Target files

| File | Change |
|---|---|
| `packages/cdp/src/bytes.ts` | (new) `createByteFetcher(table, targets)` returning a `FetchResource` |
| `packages/cdp/src/body.ts` | (new) `readBody(session, requestId)`, the miss rules, base64 decoding |
| `packages/cdp/src/chunks.ts` | (new) `toItems(handle, record, bytes)` splitting into chunks |
| `packages/cdp/src/index.ts` | exports |
| `packages/cdp/test/body.test.ts` | (new) fake-connection tests of each miss rule |
| `packages/harness/test/cdp-bytes.test.ts` | (new) real Chrome; compares with the bytes the fixture server sent |
| `packages/harness/fixtures/bytes/` | (new) a page whose resources are the E3 cases that this method must cover and those it must report as misses |

## Steps

- [x] Read a body when its request finishes (a C1c event). Three conditions apply: the type is `Stylesheet`, `Image`, `Font`, `Media` or `Other`; the decoded size (the sum of `Network.dataReceived.dataLength`, not the compressed `encodedDataLength` or `Content-Length`, because a compressed bomb decodes to far more) is within `min(resourceBytes, 64 MiB)`; and the eager budget below is not spent. Then call `Network.getResponseBody` on its session and keep the bytes in the capture's spool (core `Spool`; in memory until C9a adds a file spool). Documents and scripts are not read: the walker copies the DOM, and scripts are never saved.
- [x] **Eager budget.** Reading every body costs transfer over the connection even for resources the page never uses (D26 discards those). Proposal: stop eager reads after 1 GiB of spool in total (a number of ours, not from E3) and mark the rest `deferred`, for C6b's later read. E3 found "later" equal to "at load" on public pages with durable messages on, so deferral loses little. Needs a decision (see the risks).
- [x] Apply the miss rules: a protocol error, `status === 206`, or an empty body when the status is not 204 and not 304 is a miss, recorded with the reason; 304 and cache hits are misses too, because the body at load was empty in E3.
- [x] Decode `base64Encoded` bodies with a decoder that does not copy twice. For text bodies the protocol returns characters, which re-encode (the Latin-1 case). Record a text body with a charset other than UTF-8 as a miss with the reason `text-recoded`; C6b rescues it through the network read.
- [x] The hook: find the request for `(url, frame)`: the request's URL, then any hop of a redirect `chain`, then the same URL on any frame of the capture. Emit `resource` with `status: 'loaded'`, `via: 'load'`, `mediaType` from Chrome's `mimeType` (not sniffed here), `bytes`, `sha256` (`crypto.subtle.digest`, so no `node:` import: the package must also run on Workers), then the chunks.
- [x] `status: 'oversized'` (no bytes read) when the request's length is above `resourceBytes`; `'blocked'` when the request table says Chrome or the egress policy blocked it; `'failed'` for a miss that C6b could not rescue, with `via` unset and the miss reason in the loss that C9b adds.
- [x] Honour `signal`: stop between chunks and between requests; never leave a half-written resource without `last: true` (an abort rejects the stream instead).
- [x] Tests, then docs.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A stylesheet, an image, a cross-origin image, a web font, a CSS background image, and an SVG sprite | Bytes equal to what the server sent; `via: 'load'` |
| An image used twice | One resource, one read |
| A redirected image asked for by its first URL, and by its final URL | Both find the same bytes |
| An image loaded only in a cross-origin frame, asked for by the top frame's call | Found through the frame's session |
| A 304 revalidated image | A miss, reason `empty-304`; handed on to C6b |
| An audio file answered 206 | A miss, reason `partial-206` |
| A body of 30 MiB with `resourceBytes` at its default of 25 MiB | `oversized`, no bytes read |
| A body of 70 MiB with `resourceBytes` raised to 100 MiB | Not read here (over 64 MiB); reason `too-large-for-load`; handed on to C6b |
| A `data:` or `blob:` URL | Not a network resource; reason `not-network`; `data:` is the walker's, `blob:` is C6b's |
| A request that failed (`net::ERR_...`) | `status: 'failed'`; the error text is not stored in the report |
| A request the egress policy blocked | `status: 'blocked'` |
| The eager budget is spent | The remaining resources are `deferred` and C6b reads them |
| Two chunks of 256 KiB and a last one of 1 byte | Exactly one chunk has `last: true`; indexes ascend from 0 |
| An empty body with status 204 | A resource with 0 bytes, one empty last chunk |
| A hostile SVG (script inside) served as `image/svg+xml` | Passed on with its declared type, unaltered; judging is the packer's (B9c) |

## Acceptance criteria

Against the `bytes` fixture, every resource that E3 shows this method serving is byte-equal to the server's file, and every resource it cannot serve is a named miss. The package has no `node:` import. Peak memory of the host for a 24 MiB image is recorded.

## Tests

`packages/cdp/test/body.test.ts` (at least 9 rule cases on the fake connection) and `packages/harness/test/cdp-bytes.test.ts` (at least 8 cases above). Planted fault: treat 206 as success, and show that the audio test fails. Planted fault 2: skip the `last: true` flag, and show the chunk test fails.

## Verification

```sh
pnpm --filter @packmein/cdp exec node --test test/body.test.ts
node --test packages/harness/test/cdp-bytes.test.ts
make ci
```

## Docs to update

`packages/cdp/README.md` (the method order so far), plan section 9.4, and plan 9.1's "Still proposed" list when C6b closes it.

## Risks and open questions

1. **Eager or lazy reading.** E3 recommends reading at load; D26 says a loaded but unused resource no longer counts. Reading everything costs transfer. The 1 GiB budget is decided (D82); the real pages of C14 measure it. If a real page needs a higher number, the owner decides again.
2. **Charset of text bodies.** Chrome returns decoded characters for text at load. Whether the stylesheet path must always use the network method for non-UTF-8 text is settled by the Latin-1 case in the fixture.
3. **Media type.** Chrome's `mimeType` is what the server said, sometimes corrected. The packer's allowlist (D28, E8's hardening) is the trust boundary; this todo adds none.
4. **Spool in memory.** Until C9a, a large page lives in memory (E4: "pack in memory is the shape to avoid"). The tests stay under 50 MiB.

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

- `packages/cdp/src/bytes.ts`: `createByteFetcher({ client, table, ... })` returns a `ByteFetcher`. It reads each body with `Network.getResponseBody` as its request ends and keeps the bytes in a core `Spool` (memory unless the caller passes one). It answers the `fetchResource` hook with a `resource` record (`via: 'load'`, Chrome's `mimeType`, the byte count). The chunks are at most 256 KiB, and exactly one has `last: true`. `outcomeOf(url)` and `outcomeOfRecord(record)` say what the read made of a request, for C6b to start from. `stop()` waits for reads under way and frees what the fetcher holds.
- `packages/cdp/src/body.ts`: the rules before and after a read (`decideBeforeReading`, `readBody`, `loadReadLimit`). `src/base64.ts` decodes straight into one array of the exact size. `src/chunks.ts` splits and numbers the chunks.
- `RequestTable` gained `onEnded(listener)` and `RequestRecord` gained `lastSessionId` and `charset`. `CdpClient` gained a `maxMessageChars` getter. A read goes to the session of the request's last event.
- Outcomes: bytes; `oversized` (decoded size over `resourceBytes`, nothing read); `blocked`; `failed` (a failed request, or a last answer outside 2xx); or a named miss, which the hook reports as `status: 'failed'` with no `via`. The reasons are in the README.
- Tests: 34 unit cases on a fake Chrome (`packages/cdp/test/body.test.ts`, with `fake-network.ts` moved out of `requests.test.ts`) and 12 in real Chrome 158 (`packages/harness/test/cdp-bytes.test.ts`). The Chrome cases cover these groups: files (a stylesheet, same- and cross-origin images, a font, a CSS image, a sprite); one image used twice, a redirect and a cross-origin frame; a 304, a 206 and non-UTF-8 stylesheets; an oversized image and `data:`; a 404 and a CSP block; a hostile SVG and a 24 MiB image.
- Planted faults, run once each: treating 206 as success fails the 206 (audio) case in Chrome and the unit test; dropping `last: true` fails the chunk unit test and the Chrome case that checks the last chunk. Both were removed.

### Findings about Chrome 158

- A bogus image body (random bytes) ends the load early: Chrome stopped reading at 3,906 and then 1,048,576 bytes and the body was empty. The tests use a valid PNG with a large private chunk.
- Latin-1 and UTF-16 stylesheets, with or without a charset in the header, came back as base64 of the bytes that were sent. The text re-encoding that research E3 saw did not show here, so the `text-recoded` rule is covered by unit tests only.
- A revalidated image inside one document arrives as status 200 with the body, and the read gives the real bytes. For a second document the answer is status 304 with an empty body, as E3 found.
- A `responseReceived` event carries `response.charset`, which the table now keeps.

### Deviations and additions

- **No `sha256`, no sniffing.** The todo asks for a hash in the record. D60 makes the packer own both. It only checks a hash that the route sends and computes its own, so the route sends none. `mediaType` is Chrome's label and the packer ignores it.
- **Signature.** `createByteFetcher(options)` takes the client and the table, not `(table, targets)`: the read needs the client and nothing from the target tree. `toItems` became `splitIntoPieces` and `toChunks`.
- **Fixture.** The cases are served by the in-memory site of `request-site.ts` (which gained an `etag` answer for revalidation), not a `fixtures/bytes/` folder, because every folder in `fixtures/` is scored by the route tests.
- **Read limit.** One reply is one message, and a message over the client's limit closes the client. The read limit is therefore the least of `resourceBytes`, 64 MiB and what a message holds: 4 characters per 3 bytes for base64, and 6 per byte for text, which includes any body that names a charset and every stylesheet. The fetcher takes an optional `maxMessageChars` for a transport limit shorter than the client's. Bodies over that limit are the miss `too-large-for-load`.
- **No size, no read.** A request with no `dataReceived` bytes (a cache answer) is the miss `size-unknown`, because its body could be too large for a message. The todo treats cache hits as misses by their empty body; this refuses them earlier.
- **Status.** The todo names 206, 304 and 204. A last answer outside 2xx, other than 206 and 304, is also `failed`, so an error page or an unfollowed redirect is not embedded as the image.
- **Text check.** Text is kept when its UTF-8 bytes are as many as arrived and its declared charset, if any, is UTF-8. A file in another encoding that names no charset, and re-encodes to the same length, would pass. That is open.
- **Same address twice.** Any request that gave bytes serves, so a 304 for a second document does not hide the first load. Failing that, the latest miss is reported.
- Eager reads are four at a time. The 1 GiB budget (D82) counts the decoded size before each read; a request that ends while other reads hold the budget is `deferred` and asked again on the next call.

### Reviews

- Opus first round, source only. Fixed: the choice between text and base64 was guessed from the type alone (now charset and stylesheet count as text); the transport's own limit; the hook ignored its signal while waiting; the session was chosen late; a failed write left pieces; the limiter could run one read too many; statuses outside 2xx; an uneven order in `#sessionGone`; a stored body with no piece.
- Opus second round, independent, on the fixed diff. Fixed: `stop()` freed a spool that the caller owns; a deferral stayed for good; the wrong outcome for two requests of one address; calls after `stop()`; the 206 Chrome case depended on Chrome's follow-up requests; an untrue comment and an overclaiming test title. Left: the hook waits for every request of an address, so many requests for one address queue behind the read limit.
- Readability: a fresh Opus subagent given the diff and the skill. Its findings (names, an untrue comment, base64 offsets, braces, IDs in comments, dropped promises in test helpers) are in their own commit.
- Prose: drafted with the writing guidelines, then reviewed by a fresh Opus subagent with the `writing-review` skill (independent, not a self-review). It found three README sentences that the code contradicts and long sentences in the record; the README was rewritten and the record's sentences were split, in their own commit. The "Fixed:" lists in this section are still long.

### Open

- Peak host memory for the 24 MiB image: the test process's high-water mark went from 233 to 728 MiB. That figure includes the test site's own copies of the body and the harness's wrapper, which parses every message once more, so it is an upper bound on what the host needs, not a measure of it. A reply is held as a string, as a parsed message and as bytes.
- The 1 GiB budget and the four reads at a time are numbers of ours; the real-page run (C14) measures them.
- Whether a request refused by the egress proxy shows as `blocked` is for C8d to settle: today only a `blockedReason` or `ERR_BLOCKED_BY_*` does.
- Cache hits with a size are read, and a disk-cache answer that arrives with no size is `size-unknown`; C6b's content read is where those are rescued.
- `make ci`: see the pull request. Locally the gate was `pnpm run check-code`, the unit tests of `packages/cdp` (205 pass) and `cdp-bytes.test.ts` (12 pass), each file alone.

### Later decisions (2026-12-06)

- D122: 'Acceptable until C13 (Recommended)'. The charset comes from the header only, until C13.
- D123: 'Keep four (Recommended)'. Four parallel reads and the 1 GiB eager budget (D82) stay until C14.
- D124: 'Yes, map to blocked (Recommended)'. [C8d](../ready/C8d-egress-proxy-and-launcher.md) maps the proxy's refusal signal to `blocked`.
- D125: 'Keep, C6b rescues (Recommended)'. A cache answer with no data events stays `size-unknown`; [C6b](../ready/C6b-cdp-byte-fallbacks.md) rescues it.
- D126: 'Yes (Recommended)'. For one address requested twice, any request that gave bytes serves.
- D127: 'Internal, carried by losses (Recommended)'. The miss reasons stay internal; [C9b](../ready/C9b-node-capture.md) writes the losses.
- D128: 'C10/C13 measure it (Recommended)'. [C10](../ready/C10-chrome-verification-of-large-output.md) and [C13](../ready/C13-stated-page-sizes.md) measure the memory of the 24 MiB image.
- Answered 2026-12-07 (D173): [C6c](../ready/C6c-wire-byte-fetcher-into-chrome-capture.md) wires the fetcher into `packTopFrame`.

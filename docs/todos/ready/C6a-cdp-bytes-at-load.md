# C6a: Hand over resource bytes that Chrome read when each load finished

> **Decided 2026-12-05 (D82).** The owner chose '1 GiB, measure on real pages (Recommended)': the eager-read budget is 1 GiB of spool, and the real-page run measures it.

| Field | Value |
|---|---|
| ID | `C6a` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.4 and 9.1 ("Still proposed, from E3 and E4"), 9.4 (row C6a) |
| Depends on | C1c, C5a |
| ADRs | None |
| Branch | `feat/c6a-cdp-bytes-at-load` |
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

- [ ] Read a body when its request finishes (a C1c event). Three conditions apply: the type is `Stylesheet`, `Image`, `Font`, `Media` or `Other`; the decoded size (the sum of `Network.dataReceived.dataLength`, not the compressed `encodedDataLength` or `Content-Length`, because a compressed bomb decodes to far more) is within `min(resourceBytes, 64 MiB)`; and the eager budget below is not spent. Then call `Network.getResponseBody` on its session and keep the bytes in the capture's spool (core `Spool`; in memory until C9a adds a file spool). Documents and scripts are not read: the walker copies the DOM, and scripts are never saved.
- [ ] **Eager budget.** Reading every body costs transfer over the connection even for resources the page never uses (D26 discards those). Proposal: stop eager reads after 1 GiB of spool in total (a number of ours, not from E3) and mark the rest `deferred`, for C6b's later read. E3 found "later" equal to "at load" on public pages with durable messages on, so deferral loses little. Needs a decision (see the risks).
- [ ] Apply the miss rules: a protocol error, `status === 206`, or an empty body when the status is not 204 and not 304 is a miss, recorded with the reason; 304 and cache hits are misses too, because the body at load was empty in E3.
- [ ] Decode `base64Encoded` bodies with a decoder that does not copy twice. For text bodies the protocol returns characters, which re-encode (the Latin-1 case). Record a text body with a charset other than UTF-8 as a miss with the reason `text-recoded`; C6b rescues it through the network read.
- [ ] The hook: find the request for `(url, frame)`: the request's URL, then any hop of a redirect `chain`, then the same URL on any frame of the capture. Emit `resource` with `status: 'loaded'`, `via: 'load'`, `mediaType` from Chrome's `mimeType` (not sniffed here), `bytes`, `sha256` (`crypto.subtle.digest`, so no `node:` import: the package must also run on Workers), then the chunks.
- [ ] `status: 'oversized'` (no bytes read) when the request's length is above `resourceBytes`; `'blocked'` when the request table says Chrome or the egress policy blocked it; `'failed'` for a miss that C6b could not rescue, with `via` unset and the miss reason in the loss that C9b adds.
- [ ] Honour `signal`: stop between chunks and between requests; never leave a half-written resource without `last: true` (an abort rejects the stream instead).
- [ ] Tests, then docs.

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

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

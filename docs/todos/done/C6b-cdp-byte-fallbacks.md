# C6b: Fall back to Chrome's content and network reads, and flag possible differences

> **Decided 2026-12-06 (D125).** The owner chose 'Keep, C6b rescues (Recommended)': C6a leaves a cache answer with no data events as the miss `size-unknown`, and this todo rescues it with its content read.

> **Decided 2026-12-05 (D74).** The owner chose '`via` only (Recommended)': `via` alone flags bytes that may differ from what the page displayed. There is no new report field and no informational loss.

| Field | Value |
|---|---|
| ID | `C6b` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.4 and 9.1 ("Still proposed, from E3 and E4"), 9.4 (row C6b) |
| Depends on | C6a |
| ADRs | None |
| Branch | `feat/c6b-cdp-byte-fallbacks` |
| PR title | `feat(cdp): fall back to content and network reads for resource bytes` |
| Size | M (planned 350 lines with tests) |
| PR | — |

> **C8a result (2026-12-05):** `Network.loadNetworkResource` went through the proxy and was refused for a private name (`netError -120`, `ERR_SOCKS_CONNECTION_FAILED`) in both the browser-wide and per-context designs; it raises no `Network` or `Fetch` event, so the refusal shows only in the proxy log. See the [C8a result](../../research/capture-engine/egress-policy.md).

## Goal

Rescue what the load-time read misses, in the order E3 gave, with checks at each step, and make the report say which bytes may differ from what the page showed. After this todo the route's retrieval covers E3's measured share ("any of at load, content, network": 1,287 of 1,289 on public pages).

## Context

- [E3](../../research/capture-engine/byte-retrieval.md), recommendation steps 4 to 9: `Page.getResourceContent` "rescued the revalidated image. Its text may be re-encoded"; `Network.loadNetworkResource` from the owning frame with `includeCredentials: false` and `disableCache: false`, read with `IO.read` in chunks of 8 MiB or less, "go straight here for large bodies"; on a CSP refusal retry from a same-origin ancestor frame, never send `blob:` URLs here; for `blob:` run `fetch` in an isolated world; "report every network result as possibly different from what was displayed"; "an external fetch stays last and flagged. It was not measured."
- E3 measured the danger: network loads returned different bytes for 279 resources on public pages, mostly images (no `Accept` and no `Referer` sent; changing responses), and for service-worker responses. `includeCredentials: false` alone still sent and stored cookies on a same-origin load. `loadNetworkResource` went around the service worker.
- Plan section 9.1: "Read bytes when each load finishes, fall back with checks, and flag network re-fetches as possibly different." `ResourceRecord.via` and `ReportResource.via` hold "the route or hook that fetched the bytes".
- C8d's egress policy applies to `loadNetworkResource`: it goes through Chrome's own network stack, so the proxy sees it. C8a checks that.

## Scope

**In scope:** the three fallbacks in order; the size and status checks; the `via` values and the "possibly different" rule; the cookie behaviour of the network read under each `cookies` option; reading `IO` streams in chunks of at most 8 MiB; `blob:` through an isolated-world `fetch`.

**Out of scope:** an external fetch from the host (not built, see below); a retry loop on failures; `media: 'embed'` range handling beyond "reading whole files by network read" (listed as a risk); the policy that decides what to ask for.

## Target files

| File | Change |
|---|---|
| `packages/cdp/src/fallbacks.ts` | (new) `fromContent`, `fromNetwork`, `fromBlob` and the order |
| `packages/cdp/src/io-stream.ts` | (new) `readStream(session, handle, signal)`: `IO.read` in chunks, `IO.close` always |
| `packages/cdp/src/bytes.ts` | call the fallbacks after a miss; set `via` |
| `packages/harness/fixtures/bytes/` | extend with the miss cases of E3 (304, 206, `Vary: Accept`, per-request changing image, CSP frame, `blob:`) |
| `packages/harness/test/cdp-bytes-fallback.test.ts` | (new) |
| `packages/harness/src/server.ts` | headers and request logging that these cases need, if absent |

## Steps

- [x] Also take over what C6a records as `text-recoded`: read such stylesheets through the network method.
- [x] Order: load (C6a), then `Page.getResourceContent({ frameId, url })`, then `Network.loadNetworkResource({ frameId, url, options: { disableCache: false, includeCredentials: false } })`, then for `blob:` an `fetch` evaluated in the frame's isolated world. Stop at the first answer that passes the checks.
- [x] Checks for every method: status below 400 for the network read (`success` and `httpStatusCode`); not 206; not empty unless 204; length at most `resourceBytes`. A content read of a text type is marked `reencoded: true` internally and used only when no other method answered.
- [x] Network read: request the stream with `IO.read({ handle, size: 4 MiB })` until `eof`, joining into at most `resourceBytes`; always `IO.close`, also on error and abort. Read from the frame that owns the request; on a CSP refusal retry once from the nearest same-origin ancestor frame (E3: "asked through the top frame" worked).
- [x] Set `via: 'content'`, `'network'` or `'isolated-fetch'`. The report documents that `network` and `isolated-fetch` results may differ from the bytes the page displayed. Decided (D74): no new field; `via` carries it. Whether the report needs an explicit flag or an informational loss (`resource-refetched`, classified as dropping no content) is an owner question.
- [x] Cookies: `includeCredentials: false` is not "cookies off" (E3, D17). With `cookies: 'off'` the browser's own setting holds (C7a). With `isolated` the network read may send cookies of the context; the README says so.
- [x] `blob:`: evaluate `fetch(url).then(r => r.arrayBuffer())` in the frame's isolated world, return base64 in slices of 4 MiB; abort on `resourceBytes`.
- [x] External fetch: **not built.** A fetch from the host bypasses Chrome's cookie rules, its proxy and C8d's policy, and E3 did not measure it. A resource that all three methods miss is `failed`, and C9b's report says why. Revisit only with a measurement and the owner's yes.
- [x] Tests for each fallback and each check, then docs.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A 304-revalidated image (E3) | Rescued by the content read; `via: 'content'` |
| A web font missed at load in memory cache (E3) | Rescued by the network read; `via: 'network'` |
| An image negotiated on `Accept` (`Vary`) that was missed at load | The network read returns different bytes; the result carries `via: 'network'` and the test shows the difference is visible in the report |
| A `no-store` image that changes per request | If the load read hit, the first bytes stand; if only the network read hits, `via: 'network'` |
| An image in a frame with a strict CSP | Network read from the frame is refused; retried from the ancestor; `via: 'network'` |
| A 150 MiB body with `resourceBytes` raised to 200 MiB | Network read in 4 MiB pieces; peak host memory recorded; `via: 'network'` |
| A `blob:` image made by script | Isolated-world `fetch`; `via: 'isolated-fetch'` |
| A `blob:` URL with `javascript: false` | Not known: E3 shows isolated worlds still run with scripts off, so the `fetch` may work. The first test decides; the result is recorded as `isolated-fetch` or as `failed` with the reason `scripts-off` |
| A resource that every method misses | `failed`; no external fetch |
| A text stylesheet in Latin-1 | Raw bytes survive; the saved file decodes the same as the page |
| `IO.read` fails halfway | `IO.close` is called; the resource is `failed`; no partial bytes are emitted |
| An abort during a stream | `IO.close` is called; the stream rejects |
| A service-worker-synthesized image (E3) | Bytes from the load read when present; a network read result is flagged as possibly different |

## Acceptance criteria

On the extended `bytes` fixture, every E3 case that some method served is served by the first method that can, with the right `via`. Cases that return different bytes are visible in the report. No `IO` handle is left open after any case. The hot path of C6a is unchanged when the first method succeeds.

## Tests

At least 10 cases above in `packages/harness/test/cdp-bytes-fallback.test.ts`; unit tests of the order and the checks in `packages/cdp/test` (at least 6). Planted fault: skip `IO.close` on error, and show that the leak test (a count of open handles) fails.

## Verification

```sh
node --test packages/harness/test/cdp-bytes.test.ts packages/harness/test/cdp-bytes-fallback.test.ts
make ci
```

## Docs to update

`packages/cdp/README.md` (the order and what "possibly different" means), plan section 9.1 (the "Still proposed" list: mark what is now built), plan section 9.4.

## Risks and open questions

1. **How to flag possible differences: decided (D74).** `via` only. A new report field would change core's public surface (no changeset yet, D23), and an informational loss would add noise to every file with a network read.
2. **Service-worker pages.** A page whose service worker answers its requests may show bytes that no network read can reproduce. The route does not install or disable service workers; with `cookies: 'off'` they cannot register (E3).
3. **Media.** `media: 'embed'` needs whole files; E3's 206 cases returned slices at load. The network read returns the whole file, which for large video exceeds `resourceBytes`. Left to the media todo of row 11.
4. **Version floor.** `Network.loadNetworkResource` is the newer method (around Chrome 88). The test records the Chrome version where it answered; C2a's floor may move up if an older Chrome lacks it.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-07)

### What was built

- `packages/cdp/src/fallbacks.ts`: `rescue(input)` runs the methods that follow the load-time read, in order, and stops at the first answer that passes its checks. The content read is `Page.getResourceContent`. The network read is `Network.loadNetworkResource` with `includeCredentials: false` and the cache allowed. For `blob:`, a `fetch` runs in an isolated world of the frame and returns the bytes in slices.
- `packages/cdp/src/io-stream.ts`: `readStream` reads an `IO` stream in pieces of at most 4 MiB and closes it in a `finally`, so the handle is closed after success, a failure, an abort and a size over the limit. A stream that fails halfway gives no bytes.
- `packages/cdp/src/frame-ancestors.ts`: `ancestorsInOrigin` lists the frames above a frame that share its origin, nearest first, each with its session.
- `packages/cdp/src/bytes.ts`: `outcomeOf(url)` rescues the latest miss of an address, once per address unless it throws, under the limiter of four. A loaded outcome carries `via`: `load`, `content`, `network` or `isolated-fetch`. `createByteFetcher` takes an optional `tab`, which `captureTopFrame` passes, for the main frame and the ancestors. The hot path is unchanged when the load read succeeds.
- Tests: unit cases in `packages/cdp/test/fallbacks.test.ts` on fake sessions, and 10 Chrome cases in `packages/harness/test/cdp-bytes-fallback.test.ts`. The Chrome cases are in a second pull request (D169), because with them this change passes 900 lines.

### Rules built

- A miss is rescued unless its reason is `not-network` (other than `blob:`), `not-read-type`, `unfinished`, `session-gone` or `not-requested`. A `failed`, `blocked` or `oversized` outcome is never rescued.
- `text-recoded`, `too-large-for-load` and `partial-206` skip the content read. The first is the stylesheet case that C6a handed over. The second goes straight to the network read, as E3 advised. The third gives a slice.
- A content read of a binary type is used at once. A text type comes back decoded by Chrome, so it is kept aside, and it is used only when the network read gives nothing and the response named no charset or UTF-8.
- A content read is skipped when `Page.getResourceTree` says the resource is larger than a message can hold, because a reply over the client's limit closes the client.
- Network read checks: `success`, a status from 200 to 399 and not 206, an empty body only for 204, and a length of at most `resourceBytes`. A command error (a content security policy) is retried once from the nearest same-origin ancestor. A bad status, or any other command error, is a plain miss and is not retried.
- If every method misses, the resource stays `failed`. There is no fetch from the host.
- `via` alone flags bytes that may differ from what the page showed (D74). The README also says what `includeCredentials: false` does and does not do for cookies.

### Findings in Chrome 158

- The content read rescued a 304-revalidated image and a cached image. The network read served a Latin-1 stylesheet with its raw bytes, where the content read gave decoded text.
- A network read with no `Accept` header returned different bytes from a `Vary: Accept` image (tested on `fromNetwork` directly).
- A frame with `default-src 'none'` refused `loadNetworkResource` as a command error, `CSP violation`, not as `success: false`. The same read from the parent frame worked.
- The `fetch` of a `blob:` address in an isolated world worked, also with scripts off, so there is no `scripts-off` failure.
- A 70 MiB body with `resourceBytes` of 100 MiB was read through the network read. The test process peaked at 422 MiB, which includes the test site's own copy.

### Deviations

- The todo's 150 MiB body with 200 MiB is tested as 70 MiB with 100 MiB, the smallest body over the 64 MiB load limit.
- Of `fromContent`, `fromNetwork` and `fromBlob`, only `fromNetwork` is public, with `rescue` and `ancestorsInOrigin`; the Chrome tests use them.
- The `blob:` URL is read in the frame of its request if the table has one, otherwise in the main frame. The hook's frame number is the packer's, not Chrome's, so the fetcher cannot tell which frame asked.
- Rescued bytes do not count against the eager budget: a rescue is asked for, and a read at load is not. A rescue ends after 120 s, and a reply of `loadNetworkResource` that takes over 15 s is a miss.
- The Chrome cases make a miss by giving the fetcher an eager budget of 0, so every load is `deferred`. The 304 case therefore tests the content read of a revalidated image, not the reason `empty-304`.

### Reviews

- Opus round 1 (source). Fixed: a content read of a body of unknown or large size could close the client; the blob slice ignored the message limit; a rescue that began after `stop()`; listeners that were never removed; a stream left open when an abort came during `loadNetworkResource`; every refusal was retried from the ancestor, not only a policy; decoded text was used for a non-UTF-8 stylesheet; one caller's abort failed the callers of the same address; the eager budget was charged before a failed write; status codes such as 0 and 1xx; unvalidated media types; a short blob slice.
- Opus round 2 (independent). Fixed: a client that ended was read as a miss; decoded text without a charset could be Latin-1; a slow server could hold a place for good; any command error was retried from an ancestor; rescued bytes were charged to the eager budget; a hostile resource tree could throw.
- Readability: a fresh Opus subagent given the diff and the skill; its findings are in their own commit.
- Prose: drafted with the writing rules and reviewed by a fresh Opus subagent with `writing-review` (independent, not a self-review). Its fixes are applied.

### Checks

Locally: `pnpm run check-code`; the whole cdp suite (312 cases); and the Chrome files `cdp-bytes-fallback` (10 cases), `cdp-bytes`, `cdp-capture-resources` and `cdp-capture-frames`, one at a time. The sharded GitHub run, Bun included, is the gate. There is no changeset (D23).

### Open

- A content read of a cache answer whose size Chrome does not report (no `contentSize`) still comes back as one message and can close the client. The proposal is to read such a resource through the network read first. This is owner question 1. **Answered 2026-12-08 (D180):** read such a resource through the network read first; [C6d](../ready/C6d-network-read-first-without-content-size.md) builds it. The other items stay open.
- A read of 150 MiB holds about twice its size at the peak, because `readStream` joins the pieces. The pieces could go to the spool directly.
- Every blob read makes a new isolated world, which Chrome cannot destroy. A page with thousands of `blob:` images would leave thousands of worlds.
- A `blob:` made in a cross-origin frame is not found from the main frame, and the hook cannot say which frame asked.
- Not tested in Chrome: a web font missed in the memory cache, an image that changes per request with `no-store`, and a service-worker image. The unit tests cover the order, not these pages.
- Owner question 6: should `rescue`, `fromNetwork` and `ancestorsInOrigin` be public exports of `@packmein/cdp`? The Chrome tests use all three, and `packages/cdp/src/index.ts` exports them; `fromContent` and `fromBlob` stay private.

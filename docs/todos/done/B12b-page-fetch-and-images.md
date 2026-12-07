# B12b: Fetch a page's images in the page and embed them

> **Decided 2026-12-05 (D66, D67).** D66: the owner chose 'Return partial (Recommended)', so a page capture with a cross-origin image that lacks CORS returns `partial` with `resource-unreadable`; the page route does not refuse the page. D67: the owner chose 'Accept (Recommended)', so `fixture.json` gains the optional `options` object that this todo adds.

| Field | Value |
|---|---|
| ID | `B12b` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.3, 5.4, 5.7, 7.2 and 9.2 (row 11 onward, resources) |
| Depends on | B10, B12a |
| ADRs | None |
| Branch | `feat/b12b` |
| PR title | `feat(browser): fetch images in the page and embed them as data` |
| Size | L planned (about 400 lines of source, 600 of tests); expect more. If the diff passes 900 lines, move the `snapshot` hook parameter and its tests to their own pull request |
| PR | — |

## Goal

Make the `image` fixture work through the bundle. `walk` turns each `img` with a loaded image into an attribute `{ resource: handle }`. `snapshot` takes a `fetchResource` hook, whose page default is `createPageFetcher`, and feeds its items to `pack`. The saved file then embeds the same-origin image and reports `resource-unreadable` for the cross-origin image that the page cannot read, as `fixture.json` expects for the `page` route.

## Context

- Plan section 5.1: the host supplies `fetchResource`; section 5.3: `limits.resourceBytes` and `totalBytes`; section 7.2: "missing visual resources, weighted by area, none" on fixtures.
- [B10](B10-page-walker-and-bundle.md): `snapshot(document, options)` takes no hooks "because a parameter that nothing reads would be an option that is ignored"; the first todo that uses a hook adds it to `snapshot` and `walk`. This is that todo. B10 records a raw string `src`, which the serializer drops as `reference-dropped`.
- [B12a](../done/B12a-media-type-and-hash-in-packer.md): the packer sniffs the type and hashes. [B9c](../done/B9c-spooling-packer.md): `ResourceRequest`, `FetchResource`, resource record then chunks, `resourceBytes`.
- [E3](../../research/capture-engine/byte-retrieval.md): "flag network re-fetches as possibly different". `fixtures/image/fixture.json`: `page` route embeds `quarters.png` and reports `resource-unreadable` for the cross-origin `stripes.png`; the Chrome route embeds both.
- D17: fetching without credentials is not "cookies off".

## Scope

**In scope:** `createPageFetcher` (browser package); the walker's `src` on `img` and on `input type=image`; handle naming and de-duplication; `snapshot`'s third parameter `hooks`; the report's `resources` and `via`; size limits during reading; `walk` reading `currentSrc`. The walker emits no resource records. It returns the list of requests (`handle`, address, frame, kind), and the hook yields the one header and the chunks of each, which is what `stream.ts` accepts.

**Out of scope:** `srcset` and `picture` ([B12c](B12c-srcset-and-picture.md)); CSS references ([B11d](B11d-walker-reads-stylesheets.md)); fonts ([B12d](B12d-fonts.md)); video, audio and posters ([B12e](B12e-media-option.md)); SVG images (refused, [B18](B18-svg-and-mathml.md)); lazy loading and scrolling (the Chrome step; unowned); the Chrome route's own hook (the Chrome step).

## Target files

| File | Change |
|---|---|
| `packages/browser/src/fetch-in-page.ts` | (new) `createPageFetcher({ resourceBytes }): FetchResource`; reads the whole body up to the limit before it yields the header, so a failure becomes a `failed` header |
| `packages/browser/src/walk.ts`, `getters.ts` | `img` and `input` image attributes; save `currentSrc`, `complete`, `naturalWidth` getters |
| `packages/browser/src/snapshot.ts`, `hooks.ts`, `inject.ts` | `snapshot(document, options, hooks?)`; for each request the walker lists, call the hook and stream its items to `pack` |
| `packages/core/src/rules.ts` | add the slot `input src` (image types) to `RESOURCE_SLOTS` |
| `packages/browser/src/install.ts`, `getters.ts` | save `fetch` and `Response` reads in the early script; check them under late injection |
| `packages/harness/src/server.ts`, `manifest.ts`, fixtures | a cookie-gated image route; `fixture.json` gains an optional `options` object that tests read (first user here, later `fonts` and `media`) |
| `packages/core/src/pack.ts` | none expected; confirm the items stream accepts walker and hook items interleaved |
| `packages/harness/fixtures/image/saved.html` | already exists; the end-to-end file must score the same |
| `packages/harness/test/snapshot-image.test.ts` | (new) |
| `packages/browser/test/unsupported.test.ts` | `formText` row unchanged; add the hook parameter case |
| `docs/agents/layout.md`, `packages/browser/README.md` | document the hook and `createPageFetcher` |

## What it does (proposals)

- **Which address.** `currentSrc` when `complete` and `naturalWidth > 0`; otherwise the resolved `src` as a failed handle, so the report says why the image is missing. A `src` that is `data:` or `blob:` goes through the hook too, so it is embedded like any other.
- **Handles.** One handle per absolute address, so a repeated image is fetched once and embedded as many times as used (D26 counts each use).
- **`createPageFetcher`.** `snapshot` builds it with `limits.resourceBytes ?? DEFAULT_RESOURCE_BYTES`, because `FetchResource` takes no limit. It calls `fetch(url, { credentials: 'same-origin', cache: 'force-cache', signal })`, so a login-gated same-origin image works and the HTTP cache supplies the bytes the page already drew. A non-OK status gives a `failed` header; a CORS or network error gives `failed` with `via: 'fetch'`; a `Content-Length` over `resourceBytes` gives `oversized` before any body is read, and a body that passes the limit mid-stream is cut and marked `oversized`. Body chunks are cut to `RECORD_LIMITS.chunkBytes`.
- **Not byte-identical.** A fetch may get bytes that differ from what the page drew (a changed CDN image). The report lists `via: 'fetch'`; the Chrome route's `Network` bytes are the better source (E3). A differing re-fetch is flagged only if cheap to detect (compare `naturalWidth` and `naturalHeight` after decode is not possible in the walker; not done here; listed as a risk).
- **Order.** Fetches run one after another at first; four at a time if the end-to-end test shows time over 10 s on the fixtures (proposal, measure first).
- **Report.** Each resource gets `outcome`, `bytes`, `sha256` (from B12a) and `via`.

## Steps

- [x] Save the extra getters in `getters.ts` under E10's call rules.
- [x] Extend `walk.ts` to emit `{ resource }` attributes and the request list in the same synchronous copy; keep headers and bytes out of it.
- [x] Write `fetch-in-page.ts` and test it against a local server (Node `fetch` with fixtures, harness server for the browser case).
- [x] Add the `hooks` parameter to `snapshot`, with the default. Whichever of this todo, [B13](../done/B13-shadow-trees.md) and [B14](../done/B14-frames.md) lands first adds the parameter; the others add their own member to `SnapshotHooks`.
- [x] Write the end-to-end test; make the `image` fixture pass; add a second page for broken, oversized and repeated images.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `image` fixture, page route | `quarters.png` embedded; `stripes.png` `resource-unreadable`; report `partial`; saved file scores as the fixture says for the page route |
| An image that failed to load (`naturalWidth` 0) | A `failed` resource; `resource-unreadable`; no `src` written |
| The same image three times | One fetch, one resource entry, three `data:` addresses; `totalBytes` counts three |
| `Content-Length` 30 MiB, default limit 25 MiB | `oversized` header; no body read |
| A body that grows past the limit with no length header | Stops at the limit; `oversized` |
| A `data:` PNG and a `blob:` PNG | Embedded |
| Image with `Content-Type: text/html` and PNG bytes | Embedded (B12a decides by bytes) |
| `<img src="x" loading="lazy">` never loaded | A failed handle; `resource-unreadable`; scrolling is the Chrome step's |
| `AbortSignal` aborted mid-body | `ABORTED`; spool released |
| `credentials` | A same-origin image behind a cookie works; a cross-origin one is requested without cookies |
| Page replaced `fetch` before install | The saved `fetch` from the early hook is used; late injection reports `getters-replaced` for it too |

## Acceptance criteria

The `image` fixture, captured through the bundle in the isolated Chrome, passes the offline check and the resources score, and the report matches `fixture.json` for the `page` route (`resource-unreadable`, `partial`). A repeated image appears once in `resources`. Limits hold with the default 25 MiB and 200 MiB.

## Tests

Unit tests for `createPageFetcher` (Node, at least 10 cases) and the walker's image rows; the end-to-end test. Measures: resources (hash and area weighted; a deleted image fails), size (budget 1.6 times the unique resource bytes, plus markup), boxes, offline, scan. Planted fault: make the walker leave `src` as a string and show the area-weighted resource score fail.

## Verification

```sh
node --test packages/harness/test/snapshot-image.test.ts packages/browser/test
make ci
```

## Docs to update

Plan sections 5.1, 5.4 and 9.2, `docs/agents/layout.md`, `packages/browser/README.md`, and B10's note that `snapshot` takes no hooks.

## Risks and open questions

- **Size.** This is the largest resource todo. If the diff passes 900 lines, move `createPageFetcher` and its tests to a pull request of their own; the walker and `snapshot` then take a fake hook.
- **Cross-origin images stay lost in a page** unless the page sets CORS. Drawing to a canvas taints and cannot help. Decided (D66): the page route returns `partial` and does not refuse such pages, as the fixture expects.
- **The early hook's saved `fetch`.** B10's saved list has no `fetch`; this todo adds it and `Response` reading. Not tested against a hostile `Response.prototype`.
- **Re-fetched bytes may differ** from the displayed ones; unsolved in a page.
- **Concurrency** is unmeasured.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-07)

The walker now turns image `src` values into resource handles, and `snapshot` fetches the bytes through the page's saved `fetch`. The `image` fixture saves as `partial` (resources 1600/2800): D66 makes the cross-origin image a loss, so it does not score the same as `saved.html`.

### What was built

- `packages/browser/src/resource-requests.ts`: the walker names the `src` of each `img` and of each `input` of type image by a handle, and lists one request per address (`PageResourceRequest`: handle, address, frame, kind, `loaded`). The handle is the address as the report shows it, with a number when two addresses show alike. An image counts as loaded when `complete` is true and `naturalWidth` is above 0; its address is then `currentSrc`. Any other image is listed as not loaded, with its resolved `src`, and is never fetched. An `input` has no load state, so it counts as loaded unless its `src` attribute is empty. `walk` returns the list as `WalkResult.resourceRequests`, and the late frame comparison checks it too.
- `packages/browser/src/fetch-in-page.ts`: `createPageFetcher({ resourceBytes, saved })`, the page's default `fetchResource` hook. It calls the saved `fetch` with every option set (`GET`, `cors`, `follow`, `same-origin`, `force-cache`) and reads the whole body up to the limit before it yields the `resource` item. Statuses: `failed` for a non-2xx answer or a network error, `oversized` for a declared length or a body over the limit. A rejected fetch is tried once more with `no-cache`. Every header says `via: 'fetch'`. Chunks are 256 KiB.
- `packages/browser/src/resource-items.ts`: `snapshot` asks the hook for each loaded request after the copy, one at a time. It copies each item under the request's own handle, so a hook needs no convention for handles. A hook that throws before its header leaves the resource `failed`. The wrapper counts the bytes that hooks give against `totalBytes` as they come, and takes an oversized resource out of the sum.
- `snapshot(document, options, hooks)` takes `fetchResource` as a hook member; the parameter already existed from B13 and B14. `getters.ts` saves `fetch`, the `Response` and `Headers` readers and the stream reader, and the five image getters. Both groups are optional: a page that lacks one gets failed images or no fetch, not a refused capture. A late install that finds `fetch` replaced reports `getters-replaced`, and still reads through it.
- Core: `RESOURCE_SLOTS` gains `input src` with the image types. Harness: the server serves files under `/gated/` only with the cookie `gate=open` and under `/cors/` with `access-control-allow-origin: *`; `fixture.json` takes an optional `options` object (D67), loaded and validated in `manifest.ts`. The `image` fixture has none.
- Tests: `fetch-in-page.test.ts` (21 cases on Node, 20 and one skip on Bun, where `Response.prototype.ok` cannot be replaced), `resource-items.test.ts` (15), and `snapshot-image.test.ts` (26 Chrome cases: walker rows, a late walk, whole captures, hostile `fetch` and `Response` replacements, and the `image` fixture through the bundle with an offline check). Plus a manifest test and a server test.
- Planted fault: when the walker kept `src` as a plain string instead of a handle, the `image` fixture test failed on the report check (no image embedded) before it reached the score check.

### Results

- The `image` fixture, saved through the bundle in the page's world, reports `partial`, the loss `resource-unreadable`, `quarters.png` embedded and `stripes.png` failed, as `fixture.json` expects for the `page` route. It opens offline in Chrome. Its text score passes, and its resources score is 1600/2800, the area of the image kept. So the file does not "score the same" as the hand-written `saved.html`, which holds both images: D66 makes the cross-origin image a loss.
- Late capture of the same page: losses `getters-unverified` and `resource-unreadable`.

### Deviations and additions

- **Handles.** The todo says one handle per absolute address. The handle is the address as shown, not the raw one, because `resource-unreadable` repeats the handle in the report's loss detail and a raw address could hold credentials. The wrapper replaces any handle that a hook uses, since `ResourceRequest` carries none.
- **Signature.** `createPageFetcher` takes `{ resourceBytes, saved }` and is not exported from the package: `snapshot` builds it. The todo gave `{ resourceBytes }` only.
- **Cache retry, abort, options.** The retry past the cache, the own `AbortController` (a host's `AbortSignalLike` is not a real `AbortSignal`) and the full option set came from review.
- **Byte guard.** The todo has none. Without it a page of many 20 MiB images fills memory before `pack` checks `totalBytes`. The guard counts bytes that `pack` will refuse by type, so it is a memory limit and not D26's rule.
- **`createPageFetcher` reads through the page's built-ins after the walk.** Typed arrays, `Array` methods and `Promise` are the page's own once the synchronous copy is done. `new-document` mode does not protect this stage.
- **Docs.** `snapshot` already took `hooks`, so B10's note that it takes none is out of date; its README and the layout file now describe the image path. The `Page replaced fetch` row holds as the todo says, and any page that wraps `fetch` (an error reporter, for example) is reported `late-flagged` and `partial`.
- No changeset (D23).

### Reviews

- Opus, first round, browser source and hostile pages. Fixed: a host signal that is not a real `AbortSignal` failed every image; inherited `fetch` options (`method`, `body`) could change the request; the hook's items kept a prototype that a `then` could take; the hook needed a handle convention that nothing documented; nothing bounded fetched bytes; the image getters were required; the reader was not dropped on every failure; credentials in an address reached the report; regular expressions in address helpers.
- Opus, second round, independent, on the fixed diff. Fixed: the handle held credentials, which the loss detail repeated; the byte guard counted oversized resources against D26; an empty `input` `src` was fetched as the page; a host's own `INVALID_INPUT` ended the capture; a field read twice. Added the retry past the cache.
- Not fixed: see Open.
- Readability: a fresh Opus subagent given the diff and the skill. Its fixes are in their own commit.
- Prose: drafted with the writing skill; reviewed by a fresh subagent with `writing-review` (see the pull request for the result).

### Open

- A body that stalls holds the whole capture unless the host passes an abort signal, and `timeouts` is refused in a page. A per-resource deadline needs an agreed default in milliseconds.
- A host that returns its own `resource` items from `captureFrame` with the same handle as a walked image makes `pack` refuse the capture. The walk's handles carry no prefix.
- A cross-origin image that allows CORS is not tested end to end, and neither is "no cookies cross-origin" (the test server cannot record cookies). A fake `fetch` test checks that `credentials` is `same-origin`.
- A Content Security Policy that blocks `connect-src` fails every fetch of that address.
- Re-fetched bytes may differ from the drawn ones. Nothing detects the difference; the only signal is `via: 'fetch'` (D74).
- An `input` of type image is requested whether or not the browser showed it; a host `fetchResource` must apply its own network policy.
- `make ci`: the gate is GitHub's `code` job (see the pull request). Locally: `pnpm run check-code`; the whole core and browser suites on Node (802) and Bun; `snapshot-image.test.ts` (26), `server.test.ts` and `manifest.test.ts` one at a time. No local `ci-queue.sh` run: the machine's load was far above 100.
- Answered 2026-12-07 (D166, D170): the deadline is 30 s by default, and the rest stays as built. [B12h](../ready/B12h-page-fetch-follow-ups.md) builds the deadline, the handle prefix and the hardened fetch stage.

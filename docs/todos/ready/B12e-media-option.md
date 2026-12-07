# B12e: Keep video and audio by the `media` option

> **Decided 2026-12-05 (D61, D62).** D61: the owner chose 'Keep 25 MiB (Recommended)', so `media: 'embed'` keeps the default `resourceBytes` of 25 MiB and most video fails with `oversized` unless the caller raises the limit. D62: the owner chose 'Always drop them (Recommended)', so `autoplay` and `preload` are always dropped.

> **Decided 2026-12-05 (D46):** the owner accepted E12's video result. This todo also builds a video's current frame as its poster, for same-origin and CORS video once a frame has loaded (`readyState` 2 or more). A video with no poster and a readable frame gets the frame; a cross-origin video without CORS, or one whose frame has not loaded, keeps today's rule (no poster, `media-omitted` detail `no poster`). Expect L: if the frame work passes about 300 lines, split it into its own todo before claiming.

| Field | Value |
|---|---|
| ID | `B12e` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.3, 5.5, 7.2 and 9.2 (row 11 onward, resources and video poster); decision D27 |
| Depends on | B12b, B12a |
| ADRs | None |
| Branch | `feat/b12e-media-option` |
| PR title | `feat(browser): save a video poster by default and the media file with media embed` |
| Size | M planned (about 250 lines of source, 400 of tests, plus a harness measure); expect L |
| PR | — |

## Goal

Make `media: 'poster' | 'embed'` real. By default (`poster`) a `video` keeps its `poster` image and no media bytes; with `embed` the chosen media file travels as a resource and plays offline. The harness gains a check for media bytes, which no measure covers today.

## Context

- Plan section 5.3: `media?: 'poster' | 'embed'`, default `poster`; section 5.5: `--media` on the command line; the serializer's slots `video poster`, `video src`, `audio src`, `source src` exist ([B9a](../done/B9a-serializer-documents.md), types in `PLAYABLE_MEDIA_TYPES`).
- [E1](../../research/capture-engine/offline-output.md): `data:` audio and video posters pass in three engines; "video playback bytes, large files" were not tested. [E8](../../research/capture-engine/skeleton-verification.md): Firefox printed decoder warnings for image-typed addresses on `video`/`audio`; slot and type pairing was not enforced.
- [B12b](../done/B12b-page-fetch-and-images.md): fetch hook, limits. D29: 25 MiB per resource, so most videos are `oversized` unless the caller raises `limits.resourceBytes`.
- [B7](../done/B7-state-and-cost-measures.md) and [B5e](../done/B5e-resources.md): the harness reads images and fonts only; a video's poster is an image only if it is drawn.

## Scope

**In scope:** the video's current frame as a poster (D46, from [E12](../done/E12-canvas-and-video-frames-in-a-page.md)); `poster` handling (the attribute becomes a handle through B12b's flow); `embed` for `video`, `audio` and their `source` children via `currentSrc`; the loss code `media-omitted`, which the walker notes in its own loss list when it leaves bytes out; attribute rules for `autoplay` and `preload`; fixtures with tiny files; a media score in the harness.

**Out of scope:** `track` captions (the `track src` stays `reference-dropped`; no todo owns it, listed in the report); streaming sources (MSE `blob:`, HLS, DASH); `object` and `embed` elements (dropped by policy).

## Target files

| File | Change |
|---|---|
| `packages/harness/src/assets.ts` | tiny valid MP4, WebM, WAV and MP3 files built in code (the repository holds no third-party asset) |
| `packages/core/src/report.ts`, `losses.ts` | `'media-omitted'`, classified `false` (option, D27) |
| `packages/browser/src/getters.ts` | save `HTMLMediaElement` `currentSrc` and `HTMLVideoElement` `poster` |
| `packages/browser/src/walk.ts` | media elements: `poster` handle; with `embed`, `src` handle from `currentSrc`, `source` children removed; without, `src` and `source` children omitted |
| `packages/core/src/serialize.ts` | drop `autoplay` and `preload` (proposal) |
| `packages/harness/src/resources.ts`, `compare.ts`, `thresholds.ts` | read media bytes by hash of each `video` or `audio` that has a `src`, and score them like images by box area (proposal) |
| `packages/harness/fixtures/media/` | (new) page with a `video` with `poster`, one without, an `audio`; tiny files built in `assets.ts` |
| `packages/harness/test/snapshot-media.test.ts`, `resources.test.ts` | (new, extended) |

## What it does (proposals)

- **`poster`.** Keep `poster` as a resource. Omit `src` and `source` children; keep `controls`, `loop`, `muted`, `width`, `height`. One `media-omitted` loss with the count of elements in its detail (the log makes one loss per code). A `video` with no `poster`: nothing to show; the entry's detail says `no poster`.
- **Frame as poster (D46).** For a `video` with no `poster` (or one whose poster failed), when its source is same-origin or CORS and `readyState` is 2 or more, draw the current frame into a canvas with the saved `drawImage` and read it with the saved `toDataURL('image/png')`, in the synchronous copy. The result becomes the `poster` resource, taken by the same path as a canvas image ([B16](B16-canvas-to-image.md)). A throw (`SecurityError` for a cross-origin video without CORS) or a `readyState` below 2 leaves the video as it is today. The frame is one instant, the copy's, and a paused video shows the same frame.
- **`embed`.** Embed `currentSrc` when its bytes pass the type check; others fail with `media-type-refused`. Drop `autoplay` and `preload` always, so a saved file never starts to play by itself (D62).
- **Size.** A file over `resourceBytes` is `oversized`, so `resource-unreadable`, `partial`; the message tells the caller which option raises the limit.
- **Report.** Media resources appear in `resources` like images.

## Steps

- [ ] Extend the sniffer and the slot tests (a PNG on `video src` is refused; an MP4 on `video poster` is refused).
- [ ] Add the loss code and attribute rules.
- [ ] Walker changes for both modes, and the frame read (D46) with its saved getters.
- [ ] Add a `media-frames` fixture page: a same-origin video, a CORS video, a video without CORS and a video that has not loaded.
- [ ] Add the harness media score and its planted-deletion test.
- [ ] Fixtures and the end-to-end test, both modes.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `video poster="p.png"`, default | Poster embedded; no video bytes; `media-omitted`; file `complete` |
| Same with `media: 'embed'`, a 100 KB MP4 | Poster and video embedded; the new media check finds the same bytes |
| Video of 30 MiB with `media: 'embed'` and default limits | `oversized`; `resource-unreadable`; `partial` |
| `video` with no poster and `poster` mode, a frame loaded, same-origin or CORS | The current frame becomes the poster; `media-omitted` for the bytes only |
| Same, cross-origin without CORS | No poster; `media-omitted` detail `no poster`; no loss for the failed read beyond that |
| Same, `readyState` below 2 (no frame yet) | No poster; `media-omitted` detail `no poster` |
| `video` with a `poster` that loads | The page's poster wins; no frame is read |
| `audio controls`, `embed` | Embedded; controls kept |
| `source` children with two types | The chosen one becomes `src`; others dropped silently |
| `blob:` MediaSource `currentSrc` | Fetch fails; `resource-unreadable` |
| `autoplay` on a kept video | Attribute omitted |
| WAV bytes labelled `video/mp4` on an `audio` element | Embedded as `audio/wav` (the bytes decide, B12a) |
| `track src` | `reference-dropped` as today |

## Acceptance criteria

The `media` fixture passes the new media score, the offline check, boxes and pixels in both modes; deleting the embedded video fails the media score. Both Firefox and WebKit load the files (B6 runs) with no decoder request.

## Tests

Core unit tests (at least 15), harness end-to-end, and the harness's `resources.test.ts` deletion case for media. Measures: resources (now with media), boxes, pixels (poster), size. Planted fault: leave the media `src` as a string and show the media score fail.

## Verification

```sh
node --test packages/harness/test/snapshot-media.test.ts packages/harness/test/resources.test.ts
make ci
```

## Docs to update

Plan sections 5.3 and 7.2; `docs/agents/commands.md` if the harness gains a command; `packages/harness` README or layout row.

## Risks and open questions

- **E12 result (2026-12-05), accepted by the owner (D46):** a video's current frame can be read from the page when the source is same-origin or CORS-enabled and `readyState` is 2 or more (`drawImage` into a canvas, then `toDataURL`), in Chrome, Firefox and WebKit; a cross-origin video without CORS throws `SecurityError`, and a video that has not loaded a frame reads blank. A frame as poster is therefore possible for those cases only. See the [results](../../research/capture-engine/canvas-and-video-frames.md). The owner decided to build it (D46).
- **A video with no poster and no readable frame loses its picture.** By D27 that is informational. D46 builds the frame capture for the readable cases; whether the unreadable ones should be `partial` is not decided.
- **Dropping `autoplay` and `preload`** is decided (D62). It is our rule, not the plan's, and the owner chose it.
- **Default 25 MiB** makes `embed` fail on most video. Decided (D61): keep it. A caller who wants whole video raises `resourceBytes`; the message of an `oversized` resource says so.
- **Captions are lost** and no todo owns them.
- **Range requests.** A page's video loads in ranges, so a full fetch may differ from what played, and hashing it for the media score may be impossible for some servers. Unmeasured.
- **Loss code.** Core's policy codes (`element-dropped-by-policy`, D32) cover elements the policy requires dropped; an omission that follows an option, such as `media-omitted`, is a separate informational code.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

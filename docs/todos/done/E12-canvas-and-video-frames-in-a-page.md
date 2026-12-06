# E12: Find out what a page can read from a canvas or a video frame

> Decided: no. Recommended, awaiting the owner; see the [results](../../research/capture-engine/canvas-and-video-frames.md).

> Research first. [B16](../ready/B16-canvas-to-image.md) needs this result before it chooses between a synchronous read and a host hook.

| Field | Value |
|---|---|
| ID | `E12` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1 and 9.2 (row 11 onward) |
| Depends on | None |
| ADRs | None |
| Branch | `docs/e12-canvas-video` |
| PR title | `docs(research): record E12 canvas and video frame results` |
| Size | M (a results page of about 150 lines; spike code stays on its branch) |
| PR | — |

## Goal

Answer one question: after a page drew its canvases, which canvases and video frames can a script in the page turn into image bytes? Also record how the script tells a blank result from a real one.

## Context

- Plan section 5.1: the host supplies a hook that turns an element into an image, and "images taken after the copy are flagged and checked for change". [B10](B10-page-walker-and-bundle.md) types `ElementToImage` only.
- [B7](../done/B7-state-and-cost-measures.md): the harness reads a canvas as a hash of the pixels in its box, and a saver that swaps the canvas for an `img` loses the line.
- The `state` fixture holds a 2D canvas drawn by a script.
- [E3](../../research/capture-engine/byte-retrieval.md): the canvas export tested there was a blank canvas the script created, not a page canvas.

## Scope

**In scope:** throwaway code on `spike/e12-canvas-video`, and a results page.

**Out of scope:** the todo that builds the capture ([B16](../ready/B16-canvas-to-image.md)); a screenshot route through Chrome (the Chrome step).

## Target files

| File | Change |
|---|---|
| `spikes/canvas-frames/` on the spike branch | (new, never merged) pages, readers, runner |
| `docs/research/capture-engine/canvas-and-video-frames.md` | (new) results |
| `docs/research/capture-engine/README.md` | add the page |

## Steps

- [x] Build pages with: a 2D canvas, a canvas tainted by a cross-origin image, a WebGL canvas with `preserveDrawingBuffer` true and false, a WebGL2 canvas, a `bitmaprenderer` canvas, a canvas transferred to a worker (`OffscreenCanvas`), a canvas with a device pixel ratio of 2, a canvas inside a shadow tree and a frame, and a `video` with and without a `poster`, same-origin and cross-origin.
- [x] For each, try `toDataURL`, `toBlob` and `drawImage` into a new canvas, in the same task as the draw and in a later task, in Chrome 158, Firefox 159 and WebKit 27.2.
- [x] Record which calls throw, which return a blank image, and whether a blank can be told from a drawn one (an all-transparent test, a hash of a known blank).
- [x] Record the cost: time and bytes for a 4096 by 4096 canvas, and whether `toDataURL` blocks the page.
- [x] State the recommendation: the synchronous read, the `elementImage` hook, or both, and what the report says for the cases that stay blank.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| WebGL canvas read in a later task | Result says whether it is blank in each engine |
| Tainted canvas | The call that throws is named, and the walker's fallback |
| `OffscreenCanvas` placed on a page canvas | Whether the page can read it |
| A canvas of 0 by 0 | Recorded |
| Video frame of a cross-origin video | Whether any read works |

## Acceptance criteria

The page states, per canvas kind and engine, what is readable, how a blank is detected, and the cost, with one recommended design for B16. Unknowns are listed.

## Tests

None in the repository.

## Verification

```sh
make check
```

## Docs to update

`docs/research/capture-engine/README.md` index, and the plan's section 9.1 row for E12 (record the result).

## Risks and open questions

- Blank detection may be impossible for WebGL. If so, B16 reports a risk loss for every such canvas, and the owner decides whether that makes the file `partial`.
- A video's current frame as a poster is a feature the plan does not name. Proposal: this spike only records whether it can work; the owner decides later whether to build it.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both review rounds run (first on Opus, second independent, also Opus); findings and fixes in commit messages
- [x] `/write-readable-code` not run: no code reached `main`
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check-docs` green; `make ci` not run locally (see the record)
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-05)

- **Built:** throwaway code on branch `spike/e12-canvas-video` (commit `119162a`, pushed, never merged); [results](../../research/capture-engine/canvas-and-video-frames.md).
- **Verdict:** pass. In Chrome 158, Firefox 159 and WebKit 27.2 the saved `toDataURL` read real pixels from 2D, `bitmaprenderer`, shadow-tree, same-origin-frame and `preserveDrawingBuffer: true` WebGL canvases, and from same-origin or CORS video frames. A canvas tainted by a cross-origin image throws `SecurityError` on `toDataURL` and `toBlob`, and its `drawImage` copy is tainted. A WebGL canvas that does not preserve its buffer reads blank from the next timer task (WebKit: the next frame; one run per engine), and its PNG equals a legitimately transparent canvas, so pixels cannot tell them apart (a lost `alpha: false` buffer would read opaque black, not tested); the context's attributes can, if an early hook recorded them. Zero-size canvases return `data:,` and `null`. A 4096 by 4096 `toDataURL` took 0.18 to 0.38 s (median) and blocks the page; `toBlob` returns after 6 to 23 ms in Chrome and Firefox (longest timer gap 16 to 49 ms) and fully in WebKit.
- **Recommended, awaiting the owner:** read synchronously inside the walk with the saved `toDataURL`; record each canvas's context at creation in the early hook; report a risk loss for a recorded WebGL canvas without a preserved buffer that is read after the draw's task, whatever its pixels; use the `elementImage` hook for tainted and blank-WebGL canvases; offer forcing `preserveDrawingBuffer` only as an option. Video: read the frame when `readyState` is 2 or more and the source is same-origin or CORS; a frame as poster can work in those cases. [B16](../ready/B16-canvas-to-image.md) and [B12e](../ready/B12e-media-option.md) carry the note.
- **Found on the way:** a probing `getContext` on a canvas with no context creates one and makes the page's later `getContext('webgl')` return `null`, so the recorder is safer than a probe. All three engines let the page read a canvas whose control moved to a worker, which the HTML standard permits. Firefox's blank PNG differs from a fresh canvas's PNG, so a hash-of-blank test fails there. Chrome and WebKit matched. My first reader called `getContext` unsaved and broke on a page that replaced it; the saved native fixed it. The route filter aborted WebKit's `blob:` worker URLs until it let them through.
- **Not tested:** a real GPU, WebGPU, `alpha: false` canvases, WebGL in a worker, wide-gamut canvases, the MP4 source, playing or protected video, MediaSource video, real pages, `Cross-Origin-Embedder-Policy`, the public internet (cross-origin was a second local origin), packmein's own walker and `elementImage` route (screenshots came from Playwright), Safari itself.
- **Deviations:** the branch is `docs/e12-canvas-video` and the spike branch `spike/e12-canvas-video`, not the names in the todo. The 4096 timings ran under a load average of 10 to 46.
- **Reviews:** `/write-readable-code` not run, as no code reached `main`. The first Opus review found a wrong claim about the specification (a worker-moved canvas may be read), an unsupported `createImageBitmap` claim, a blank test that misses `alpha: false`, commands that did not reproduce the files, and an overreaching verdict; all were fixed or marked untested. The second, independent Opus review found drifted summaries, inconsistent `toBlob` figures and a muddled late-injection case; fixed. `writing-review` was a self-review against the skill's rules, not independent.
- **make ci:** not run locally: the shared queue was blocked, the PR is docs-only, and CI's gate, docs, changes and actions-lock checks passed (the code job is skipped for docs-only changes). `make check-docs` passed locally. No Bun run.
- **Still open:** the owner's decision on B16 and B12e, and whether a blank-risk canvas makes the file `partial`.

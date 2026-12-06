# A page can read most canvases and video frames, but not tainted canvases, cross-origin video or WebGL after the frame

> Recommended, awaiting the owner: see [B16](../../todos/ready/B16-canvas-to-image.md) and [B12e](../../todos/ready/B12e-media-option.md).

**As of December 2026.** Experiment E12 asked which canvases and video frames a script in the page can turn into image bytes after the page drew them, and how that script tells a blank result from a real one. Code is in `spikes/canvas-frames/` on branch [`spike/e12-canvas-video`](https://github.com/permpress/packmein/tree/spike/e12-canvas-video/spikes/canvas-frames) (commit `119162a`), which is never merged. Raw results went to its git-ignored `out/` folder and are not committed.

## The verdict is "pass": one read covers most kinds, three cases cannot be read, and a few more need a condition

A walker that calls the saved `toDataURL` on a canvas read real pixels for most kinds tried in Chrome 158.0.8127.108, Firefox 159.0 and WebKit 27.2. Three cases cannot be read. A canvas tainted by a cross-origin image throws `SecurityError`. A cross-origin video without CORS is tainted the same way. A WebGL canvas without `preserveDrawingBuffer` reads blank once the page has painted.

A canvas of 0 by 0 has no pixels. Other cases read only under a condition: a video needs a loaded frame, a closed shadow root needs an early hook, a cross-origin iframe needs a read inside it, and a canvas moved to a worker can read blank right after the worker draws. A blank result is told from a drawn one by decoding the PNG and counting non-transparent pixels. That test cannot tell a lost WebGL buffer from a canvas the page left empty, and it misses a lost buffer in a context created with `alpha: false` (opaque black, not tested). The walker needs the context's attributes to flag the WebGL case. Every result below comes from one run per engine.

## The setup used two local origins, three engines and no public network

Chrome ran as the installed Google Chrome, headless, through the pinned `playwright-core` 1.65.1. Firefox and WebKit are Playwright's cached builds. Pages came from two local servers (`127.0.0.1` and `localhost` on different ports), so the second origin is cross-origin; paths under `/cors/` add `Access-Control-Allow-Origin`. A route filter aborted every other request, and none reached it in Chrome and Firefox. In the first WebKit run the filter aborted two `blob:` worker URLs, so those two pages failed; I allowed `blob:` and `data:` and reran them. The machine was loaded by other sessions (load average 10 to 46), so all timings are noisy.

```sh
cd spikes/canvas-frames
./run-all.sh plain                                   # 25 pages plus dpr 2 when the files were made; 26 now, with webgl-moments
./run-all.sh force webgl-pdb-true,webgl-pdb-false,webgl2-pdb-false,webgl-cleared-transparent,shadow-closed,noctx-probe,2d
node run-matrix.mjs webkit plain bitmaprenderer-worker,offscreen-transferred workers   # after allowing blob: URLs
node run-matrix.mjs <engine> plain webgl-moments moments                               # chrome, firefox, webkit
node run-cost.mjs <engine>                           # chrome, firefox, webkit
node summarise.mjs out/chrome-plain.json
```

Each page draws a red fill, then reads the canvas three ways with the clean natives that `reader.js` saved before the page ran: `toDataURL`, `toBlob`, and `drawImage` into a new canvas followed by `getImageData`. A read happens at the draw (same task), by a 300 ms timer, and later from the runner. The reader decodes each PNG and counts non-transparent pixels and checks the middle pixel. A Playwright element screenshot of the same canvas is the ground truth for what the page shows. It is not packmein's capture route.

## Readable kinds: 2D, `bitmaprenderer`, shadow trees, same-origin frames and WebGL that kept its buffer

| Kind | Chrome 158 | Firefox 159 | WebKit 27.2 |
|---|---|---|---|
| 2D canvas | drawn | drawn | drawn |
| 2D with a CORS image (`crossorigin`, header present) | drawn | drawn | drawn |
| `bitmaprenderer`, bitmap made on the main thread | drawn | drawn | drawn |
| `bitmaprenderer`, bitmap made in a worker | drawn | drawn | drawn |
| WebGL and WebGL2, `preserveDrawingBuffer: true` | drawn, also later | drawn, also later | drawn, also later |
| 2D canvas drawn by a worker after `transferControlToOffscreen` | drawn | drawn | blank at 100 ms, drawn later |
| Canvas in an open shadow root | drawn | drawn | drawn |
| Canvas in a closed shadow root | drawn through a hook (below) | same | same |
| Canvas in a same-origin frame | drawn from the parent and in the frame | same | same |
| Canvas in a cross-origin frame | not reachable from the parent; drawn inside the frame | same | same |
| Page replaced `toDataURL`, `toBlob`, `getContext` after the draw | saved natives read drawn | same | same |
| Device pixel ratio 2, canvas 200 by 100 drawn at 100 by 50 CSS pixels | 200 by 100 pixels | same | same |

"Drawn" means the three reads agreed and the middle pixel was the fill. The CSS box was 100 by 50 at ratio 1 and 2, and the bitmap read was 200 by 100 in both, so `toDataURL` keeps the canvas's `width` and `height`. An element screenshot differs: 100 by 50 at ratio 1 and 200 by 100 at ratio 2, so an `elementImage` result changes size with the ratio. "Drawn" for the video table means any non-transparent pixel.

Two results need a note. All three engines let the page read a canvas whose control moved to a worker, which the HTML standard permits (only `getContext` throws for it); the reads returned the worker's pixels. WebKit's first read, 100 ms after the worker finished, was blank and the next was not, so a read there can race the worker. A `bitmaprenderer` canvas holds its bitmap, so a later read stays valid. Only 2D drawing in a worker was tested; WebGL in a worker, which a main-thread `getContext` hook cannot see, was not.

The closed shadow root needs an early hook that wraps `attachShadow`, a visible change beyond D22's saved getters. A page script cannot reach `host.shadowRoot`, but a script that wrapped `Element.prototype.attachShadow` before page code ran collected the root and read the canvas in all three engines. [E10](clean-getters.md) did not test an `attachShadow` wrap against a page that replaces it.

## Blank WebGL after the frame cannot be told from an empty canvas by pixels

| Read moment, WebGL (not WebGL2), `preserveDrawingBuffer: false` | Chrome | Firefox | WebKit |
|---|---|---|---|
| In the task of the draw | drawn | drawn | drawn |
| In a microtask after the draw | drawn | drawn | drawn |
| In a `requestAnimationFrame` callback of the same frame | drawn | drawn | drawn |
| In a zero-delay timer task | blank | blank | drawn |
| In the next frame's callback | blank | blank | blank |
| After 300 ms or from the runner | blank | blank | blank |

Reads after the buffer was cleared decoded to fully transparent pixels in WebGL and WebGL2 alike. The element screenshot still showed the red fill in every engine, so the page was not blank, only the readback. A WebGL canvas that the page legitimately cleared to transparent decoded to the same pixels. No pixel test separates the two, and a lost buffer in an `alpha: false` context would read opaque black, so a transparency test would call it drawn. The order of the reads was not timestamped, so "same frame" is inferred from which reads were drawn.

Two page-side facts do separate them. First, `getContext('webgl')` or `getContext('webgl2')` on a canvas that already has that context returns the same context, and `getContextAttributes().preserveDrawingBuffer` says whether the buffer survives. Second, an early hook that wraps `getContext` records the type and the requested `preserveDrawingBuffer` of each canvas as it is created, with no probe (the spike's recorder keeps nothing else and overwrites on each call; no attributes means false). Without an early hook there is no recorder. The walker then probes (and may harm an idle canvas), flags every WebGL canvas, or flags none. A probe on a canvas that has no context yet creates one: on a fresh canvas the probe made a WebGL2 context, and the page's later `getContext('webgl')` returned `null` in all three engines. The recorder avoids that harm, so it is the safer source.

A hook that forces `preserveDrawingBuffer: true` made every later read return the drawn pixels in all three engines. It changes what the page sees in `getContextAttributes()`, and it keeps the buffer alive, which can cost frame time. I did not measure that cost. The pages only call `clear`, so the rescue is shown for them alone. In force mode `reader.js` loaded after the hook, so its saved `getContext` was the wrapper; the probe reported `true` because the forced attribute is the real one.

## A tainted canvas throws on every read, and the copy is tainted too

| Call on a canvas tainted by a cross-origin image | Result in all three engines |
|---|---|
| `toDataURL`, `toBlob` | throws `SecurityError` (synchronously, including `toBlob`) |
| `drawImage` into a new canvas | does not throw; the copy is tainted |
| `getImageData` or `toDataURL` on that copy | throws `SecurityError` |

So `toDataURL` is the call that throws first, and the walker's fallback is the `elementImage` hook (a screenshot of the element, which showed the drawn red in all three engines about 700 ms after the draw on a static page), or a loss when no `elementImage` hook exists. By reasoning, not by test, redrawing the page's own image does not help, since the copy is tainted. A cross-origin image with `crossorigin="anonymous"` and a permissive header left the canvas readable, but the walker cannot add that header after the page drew.

## Zero-size canvases return an empty answer and are recorded as no image

For a canvas of 0 by 0, 0 by 10 and 10 by 0, all three engines returned the string `data:,` from `toDataURL`, `null` from `toBlob`, and threw `InvalidStateError` from `drawImage`. The walker should skip these and note no loss, as [B16](../../todos/ready/B16-canvas-to-image.md) already proposes.

## Video frames read when the frame is loaded and the source is same-origin or CORS

| Video case | Chrome | Firefox | WebKit |
|---|---|---|---|
| Same-origin, with `poster`, frame loaded and seeked | drawn | drawn | drawn |
| Same-origin, no `poster` | drawn | drawn | drawn |
| Same-origin, `preload="none"`, with `poster` | blank, `readyState` 0 | same | same |
| Cross-origin, no `crossorigin` attribute | `drawImage` works, the copy is tainted, reading it throws `SecurityError`; the `createImageBitmap` read also threw `SecurityError` (the reader cannot separate a rejection from a tainted bitmap) | same | same |
| Cross-origin, `crossorigin="anonymous"` plus CORS header | drawn | drawn | drawn |

The frame comes from `drawImage(video)` into a canvas, or `createImageBitmap(video)`, then the canvas reads above. Both worked in the same cases, the clip chosen was the WebM source in all three engines, and `createImageBitmap` of a video with no data threw `InvalidStateError`. A video with no loaded frame draws nothing, so the result is fully transparent. This clip's frames are opaque (WebM can carry alpha), so a transparent result there is a true blank, and `readyState` below 2 explains it.

The `poster` itself is an ordinary image. A same-origin poster drew through `new Image()` and `getImageData`; a cross-origin one was tainted (`SecurityError`). A host that fetches the poster outside the page (not tested) may not meet that limit; the in-page fetch of [B12b](../../todos/ready/B12b-page-fetch-and-images.md) follows the same CORS rules. The current frame as a poster therefore works for same-origin and CORS video, and cannot be read from the page for cross-origin video without CORS. All three engines picked the WebM source, probably because it was listed first; I did not test the MP4 source.

## A 4096 by 4096 PNG read costs 0.18 to 0.38 s of main-thread time (median) and 4 to 10 million characters

The canvas held a gradient and 20,000 seeded random rectangles. The `toDataURL` row is the median of three calls, with the range in brackets (the first call in a page is slower); the other rows are one call. WebGL 4096 with a kept buffer took 373, 737 and 470 ms (Chrome, Firefox, WebKit) for the first call.

| 4096 by 4096 | Chrome | Firefox | WebKit |
|---|---|---|---|
| `toDataURL('image/png')`, ms | 192 (178 to 369) | 178 (162 to 214) | 383 (383 to 667) |
| Characters returned | 7.5 M | 3.7 M | 10.6 M |
| `toBlob` call returns after, ms | 23 | 6 | 367 |
| `toBlob` finished after, ms | 202 | 142 | 367 |
| Longest gap in a 1 ms timer during `toBlob`, ms | 49 | 16 | 0 (the call blocked) |
| `getImageData`, ms | 102 | 22 | 47 |

`toDataURL` blocks the page for its whole duration in all three engines. `toBlob` hands the encoding to another thread in Chrome and Firefox, so the call returned after 6 to 23 ms (the longest timer gap was 16 to 49 ms), but in WebKit it blocked for the whole call. At 2048 by 2048 `toDataURL` took 33, 41 and 87 ms. The PNG size depends on the encoder, so the same pixels came out at 5.7 MB in Chrome, 2.8 MB in Firefox and 8.0 MB in WebKit. JPEG at quality 0.9 was faster (115 to 180 ms) but lossy, and WebP was not supported in WebKit (it returned PNG). This test canvas fits the 25 MiB limit per resource ([D29](../../plans/packmein-v1.md)) in every engine, though a noisier 4096 canvas (64 MiB of raw RGBA) may not, and WebKit's base64 string is 10.6 M characters long.

## Recommendation (opinion): read synchronously inside the walk, record contexts early, and use the hook for what stays blank

1. **Read each canvas with the saved `toDataURL('image/png')` inside the walk**, as B16 proposes. Test the decoded PNG for fully transparent pixels. `toBlob` blocks less (6 to 23 ms in Chrome and Firefox) but is asynchronous, so it cannot sit inside one synchronous copy. `drawImage` itself took 0 to 14 ms at 4096; `drawImage` plus an encode was not measured.
2. **Record each canvas's context at creation** in the early hook of [D22](../../plans/packmein-v1.md). This wraps `getContext`, which a page can see, so it goes beyond D22's saved getters. Do not probe `getContext` on a canvas that may have none. On late injection, with no recorder, report a risk loss for every WebGL canvas the walker can see, or accept no detection.
3. **Treat a recorded WebGL canvas with `preserveDrawingBuffer` false that is read after the draw's task and its `requestAnimationFrame` callback as unreadable, whatever its pixels.** It reports a risk loss, since pixels cannot say whether the page drew nothing (and `alpha: false` or a WebGL canvas in a worker evades the transparency test or the early recorder). No loss code for this exists yet; the owner would pick one and its D27 class. The walk has a short window, the same frame as the page's draw, in which such a buffer is still readable; a capture that runs later gets blank.
4. **Call the `elementImage` hook for tainted canvases and for blank WebGL canvases.** A screenshot, taken 700 ms or more after the draw, showed the drawn pixels for both in all three engines. Plan 5.1 flags images taken after the copy, and these would carry that flag. This spike did not test the hook as packmein would call it. The synchronous read plus the hook is the design. My opinion, not a measurement: the hook alone costs a round trip for every canvas, and the read alone loses tainted and WebGL pages.
5. **Make `preserveDrawingBuffer` forcing an option, off by default.** It rescues WebGL pages in the three engines, but it changes the page's own context attributes.
6. **Skip zero-size canvases without a loss.** Read a canvas moved to a worker, and expect that a read right after the worker finishes can be blank in WebKit.
7. **For video, read the frame only when `readyState` is 2 or more** (a threshold from the specification; only 0 and 4 were seen) and the source is same-origin or CORS. Otherwise keep the poster as [B12e](../../todos/ready/B12e-media-option.md) does. A cross-origin video without CORS stays unreadable from the page; the hook is the only route.

The cases that stay blank are WebGL read after the paint (when no `elementImage` hook exists), tainted canvases (same), and cross-origin video without CORS, plus the conditional cases above. The report should name each as a risk loss with the canvas's position. Whether such a file is `partial` is for the owner; pixels cannot separate a lost WebGL buffer from an empty canvas, so the loss has to come from the recorded attributes.

## The result stops short of a GPU, real pages and several canvas kinds

- **Not tested:** a real GPU. All three engines ran on this Mac in headless mode, and I did not confirm which WebGL backend they used. Readback timing on a GPU may differ, and the WebGL standard leaves the moment of clearing to the browser, as WebKit's later blank shows; the blank rules come from the specification and held in all three engines here.
- **Not tested:** WebGPU canvases, WebGL with `alpha: false`, ``antialias: false` or `premultipliedAlpha: false`, WebGL in a worker, wide-gamut color spaces, `willReadFrequently`, canvases above 4096, and a canvas in a sandboxed frame.
- **Not tested:** the MP4 source, playing or ended video, MediaSource (`blob:`) video, protected (EME) video, `requestVideoFrameCallback`, and a poster while the video is playing.
- **Not tested:** real pages or libraries (chart libraries, maps, games), and any site that sends `Cross-Origin-Embedder-Policy`.
- **Not tested:** packmein's own walker, hook or screenshot route, and Safari itself rather than Playwright's WebKit. The frame results used Playwright's per-frame evaluate, not the bundle injected per frame.
- **Not tested:** the public internet. Cross-origin meant a second local origin, so redirects, credentials and CORS preflights were not exercised.
- **Not tested:** a lost WebGL context, a canvas drawn between the walk's start and its read, and animation loops.
- **Caveat:** a PNG's bytes for the same pixels differ by engine. In Firefox a blank canvas's PNG did not equal a fresh canvas's PNG, so the "hash of a known blank" test failed there. Chrome and WebKit matched. The decoded-pixel test worked in all three, and it is the one to build.

# B16: Keep what a canvas shows

> Depends on research: [E12](../done/E12-canvas-and-video-frames-in-a-page.md) says which canvases a page can read and how to detect a blank one. The design below is our proposal, and the first step revises it against E12's result.
>
> **Decided 2026-12-05 (D38, D40):** the owner accepted E12's recommendation. The walker reads a canvas synchronously with the saved `toDataURL` (D38), and the early hook also wraps `getContext` and `attachShadow`, which extends D22's saved getters. A WebGL canvas that cannot be read (no preserved buffer, read after the draw's task) is a content-dropping loss, so the file is `partial` (D40): this todo adds the loss code `canvas-unreadable` (proposed name) and lists it in `LOSS_DROPS_CONTENT` as `true`.
>
> **E12 result (2026-12-05), accepted by the owner (D38, D40):** see the [results](../../research/capture-engine/canvas-and-video-frames.md). The synchronous saved `toDataURL` read is right for 2D, `bitmaprenderer`, shadow-tree, frame and buffer-preserving WebGL canvases in Chrome, Firefox and WebKit. Detect a blank by decoding the PNG and counting non-transparent pixels. Pixels cannot tell a blank WebGL canvas (no `preserveDrawingBuffer`, read after the frame) from an empty one, so the early hook should record each canvas's context type and attributes, and the walker should report a loss for a recorded WebGL canvas without a preserved buffer that is read after the draw, whatever its pixels. Do not probe `getContext` on a canvas with no context. A tainted canvas throws `SecurityError` on `toDataURL`; the `elementImage` hook is the fallback. Forcing `preserveDrawingBuffer` is an option, not a default. The owner decided that a blank-risk canvas makes the file `partial` (D40).

| Field | Value |
|---|---|
| ID | `B16` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 7.2 and 9.2 (row 11 onward, canvas); decision D27 |
| Depends on | B15c, B11e, B12b, B13, E12 |
| ADRs | None |
| Branch | `feat/b16-canvas-to-image` |
| PR title | `feat(browser): keep a canvas's drawn image as a background of the canvas element` |
| Size | M planned (about 250 lines of source, 400 of tests); expect L |
| PR | — |

## Goal

Make the whole `state` fixture pass through the bundle. The walker turns each canvas it can read into an image resource and a `canvas` state record. The serializer then writes the `canvas` element with that image as its background, so the state measure still finds a `canvas` and the pixels in its box match.

## Context

- Plan section 5.1: the host supplies a hook that turns an element into an image; "images taken after [the copy] are flagged and checked for change". [B10](B10-page-walker-and-bundle.md) types `ElementToImage` (async).
- [B7](../done/B7-state-and-cost-measures.md): the state measure hashes the pixels in a canvas's box; "a saver that replaces a canvas with an `img` of the same pixels loses the line". The `state` fixture's hand-written file keeps the `canvas` and draws its content as a background of data.
- [B8](../done/B8-record-and-report-types.md): `ElementState` `{ type: 'canvas'; image: ResourceHandle }`. [B9a](../done/B9a-serializer-documents.md): state records are not written, and [B15b](B15b-write-form-state.md) keeps `state-dropped` for a canvas record until this todo.
- [B11e](../done/B11e-inline-style-attributes.md): the `{ css }` attribute form this todo uses for a generated style. [B12b](../done/B12b-page-fetch-and-images.md): resources and the packer's type and hash ([B12a](../done/B12a-media-type-and-hash-in-packer.md)).
- [E12](../done/E12-canvas-and-video-frames-in-a-page.md): what a page can read.
- `fixtures/state`: a 2D canvas drawn by script, a shadow checkbox ([B13](../done/B13-shadow-trees.md)), forms ([B15c](B15c-walk-form-state.md)).

## Scope

**In scope:** the early hook's wrap of `getContext` (it records each canvas's context type and attributes) and of `attachShadow` (D38); the loss `canvas-unreadable` for a recorded WebGL canvas without a preserved buffer, read after the draw's task (D40); reading 2D canvases the page can read; the `canvas` state record with an image resource; the serializer's background style; the `elementImage` hook for canvases the page cannot read (host-supplied, plumbing only); losses for what stays blank or unreadable; a `canvas-kinds` fixture.

**Out of scope:** a video's current frame as a poster ([B12e](B12e-media-option.md) builds it, D46); WebGL capture through a screenshot (Chrome step); `OffscreenCanvas` drawn in a worker beyond what E12 finds.

## Target files

| File | Change |
|---|---|
| `packages/browser/src/walk-canvas.ts` | (new) reads a canvas through saved `toDataURL`; decodes the base64 into bytes; returns a resource header and chunks |
| `packages/browser/src/getters.ts`, `walk.ts` | save `HTMLCanvasElement.prototype.toDataURL`, `width`, `height`; `WalkResult` gains `images` (resource items) |
| `packages/browser/src/install.ts`, `getters.ts` | the early hook wraps `HTMLCanvasElement.prototype.getContext` (records context type and attributes, never probes a canvas that has no context) and `Element.prototype.attachShadow` (D38); the wrappers live behind the frozen object and keep the page's behaviour |
| `packages/core/src/report.ts`, `losses.ts` | add `canvas-unreadable` to `LOSS_CODES`, with `LOSS_DROPS_CONTENT['canvas-unreadable'] = true` (D40) |
| `packages/browser/src/snapshot.ts`, `hooks.ts` | pass `images` to `pack`; call `elementImage` for canvases the walker could not read |
| `packages/core/src/serialize.ts` | write a `canvas` state record as `{ css }` background longhands on the element, merged after any existing `style` |
| `packages/harness/fixtures/canvas-kinds/` | (new) 2D, tainted, WebGL (both buffer settings), zero size |
| `packages/harness/test/snapshot-canvas.test.ts` | (new) |
| `packages/core/src/losses.ts` | `state-dropped` back to `false`, with its comment |
| `packages/harness/fixtures/state/fixture.json` | expected policy loss on the `page` route |
| `docs/agents/layout.md`, `packages/browser/README.md` | document |

## What it does (proposals)

- **Read.** For each `canvas` with nonzero size, call the saved `toDataURL('image/png')` inside the copy. A throw (tainted) or an unreadable kind makes a resource header with status `failed`, so the packer reports `resource-unreadable` (content, so `partial`). The bytes come out as items next to the records.
- **Blank.** A readable canvas is decoded and its non-transparent pixels counted, as E12 found. A recorded WebGL canvas without `preserveDrawingBuffer`, read after the draw's task, reports the loss `canvas-unreadable` whatever its pixels, and the file is `partial` (D40). A blank 2D canvas stays unreported.
- **Write.** `canvas` keeps its attributes. The serializer adds `background-image:url(<token>);background-size:100% 100%;background-repeat:no-repeat` to its `style`, after the page's own declarations, using B11e's attribute form so the token sits in `url("...")`. The `canvas` element, its `width` and `height` and its CSS selectors stay.
- **Hook.** For an unreadable canvas the host's `elementImage` may return PNG chunks; the walker has marked the node, and the result takes the same path. The Chrome step builds the real hook.
- **Order and flags.** The synchronous read needs no change flag. Images from the hook are taken after the copy and flagged in the report's resource `via` (`element-image`), so a caller can tell. Checking them for change is the Chrome step's.
- **Limits.** The encoded text length is checked against `resourceBytes` before decoding (`oversized`).

## Steps

- [ ] Read E12's result and change this file where it differs (record the change at the top).
- [ ] Wrap `getContext` and `attachShadow` in the early hook (D38) and add the loss code `canvas-unreadable` with its `LOSS_DROPS_CONTENT` entry `true` (D40); the typecheck forces the table row.
- [ ] Write `walk-canvas.ts` and the `images` path through `snapshot`.
- [ ] Write the serializer rule; test the merge with an existing `style`.
- [ ] Build `canvas-kinds`; run the `state` fixture end to end.
- [ ] Stop noting `state-dropped` for canvas records, and set `LOSS_DROPS_CONTENT['state-dropped']` to `false` in `losses.ts`. This is the flip the owner asked for (2026-12-05): state is now written, so the code names only state withheld on purpose (secrets, `formText` false, modal dialogs). Update the comment on the table entry and the D27 notes in the plan. The entry reads `true` today (D33).

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `state` fixture, `formText: true` | Whole fixture scores 1: canvas pixels equal, checked boxes, dialog, typed text, shadow checkbox; `complete` apart from the policy loss for its `script` |
| Tainted 2D canvas | `resource-unreadable`; `partial`; the `canvas` element is kept blank |
| WebGL canvas read in a later task, no preserved buffer | `canvas-unreadable`; `partial` (D40), whatever the pixels |
| WebGL canvas with `preserveDrawingBuffer: true` | Read as an image; no loss |
| `getContext` called on a canvas twice, or with a name the page invented | The page gets the browser's own answer; the record keeps the first context type |
| Canvas 0 by 0 | No record; no loss |
| Canvas with its own `style="background:red"` | Both declarations written; ours last; the red shows under transparent pixels |
| A canvas whose PNG passes `resourceBytes` | `oversized`; `resource-unreadable` |
| Canvas inside a shadow root | Read the same way (a canvas in a frame is not scored: the state reader reads canvases of the main document only) |
| `toDataURL` replaced by the page | The saved one is used (E10) |
| The same canvas drawn on twice by an animation loop | The record holds one instant (the copy) |
| Two canvases with identical pixels | Two resources with one hash; one stored by an app |

## Acceptance criteria

The `state` fixture passes the state measure, pixels and boxes through the bundle, and the offline check in three engines. The tainted fixture reports `resource-unreadable`. `make ci` passes.

## Tests

End-to-end tests above, plus unit tests for the serializer merge and the walker (at least 15 cases). Measures: state (canvas line by pixel hash), pixels, boxes, resources (the image hash), size. Planted fault: blank the image and show the state hash and the pixels score fail.

## Verification

```sh
node --test packages/harness/test/snapshot-canvas.test.ts
make ci
```

## Docs to update

Plan sections 5.1 and 9.2 and the D27 notes on `state-dropped` (and the D40 row, which names the loss code once it exists); `docs/agents/layout.md`.

## Risks and open questions

- **Policy losses in `state/fixture.json`.** The fixture holds a `script`; its `page` route lists `element-dropped-by-policy` for the `script`.
- **Scaling.** The browser scales the canvas bitmap and a background through different paths; pixel equality needs a fixture check in each engine. Not known.
- **Memory.** A large canvas makes a base64 string in the page, then bytes; E12 records the cost.
- **Decided (D40):** an unreadable WebGL canvas makes the file `partial`. What stays open: a WebGL canvas that was read before the draw's task is a readable image, and the blank check cannot tell it from a deliberate empty one.
- **`img` instead of a background** would be simpler but breaks the state measure and selectors; we chose the background.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

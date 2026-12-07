# B14: Walk frames the page can read and ask the host for the rest

| Field | Value |
|---|---|
| ID | `B14` |
| Status | `ongoing` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.7, 7.2 and 9.2 (row 11 onward, frames); decisions D22, D25 and D31 |
| Depends on | B10, B13 |
| ADRs | None |
| Branch | `feat/b14-frames` |
| PR title | `feat(browser): walk readable frames and take the others from the captureFrame hook` |
| Size | M planned (about 250 lines of source, 400 of tests); expect L |
| PR | — |

## Goal

Make frames part of a capture. The walker reads each `iframe` whose document the page can read (same origin, `srcdoc`, `about:blank`) as another frame of records. For any other `iframe` it asks the `captureFrame` hook the host supplies, and with no hook the frame is written empty with `frame-unreadable`, which is what the `frames` fixture expects of the `page` route. A same-origin nested fixture then passes every measure.

## Context

- [B9b](../done/B9b-serializer-shadow-and-frames.md): an `iframe` with a readable `childFrame` becomes `<iframe sandbox="" srcdoc="...">` holding the child's document. A missing entry, a root that is not `html`, the depth limit or a reused frame gives an unreadable frame. Cross-origin frames come from the host; sandbox and `srcdoc` rules are the serializer's. `frame` and `frameset` stay dropped.
- [B10](../done/B10-page-walker-and-bundle.md): `CaptureFrame` is typed in core ([B8](../done/B8-record-and-report-types.md): `captureFrame(request, signal) => AsyncIterable<CaptureItem>`) and "only typed here". Node ids count per frame; frame ids count per capture, and the top frame is 0.
- Plan section 5.1: the host supplies a hook that captures a child frame. D25 and D31: frame depth 8 on every route, and the scan accepts what the packer writes.
- [E10](../../research/capture-engine/clean-getters.md): frames the hook does not cover (`srcdoc`, `document.write`, popups) were not tested. The parent's saved getters can read a child's nodes, although the child's own prototypes may be tampered with by the child's scripts.
- `fixtures/frames`: the top page and a third frame on origin A, a middle frame on origin B. `fixture.json`: the `page` route gets the top text and `frame-unreadable`; the Chrome route gets all three texts.
- [B5d](../done/B5d-frame-text.md): the harness reads the text of frames in other processes.

## Scope

**In scope:** `walkFrame` recursion in `walk.ts` through `contentDocument`; frame ids; the `captureFrame` hook plumbing in `snapshot`; a depth stop at `limits.frameDepth`; frames inside shadow roots; the not-loaded and sandboxed cases; a `frames-same-origin` fixture.

**Out of scope:** the real cross-origin route through the debugging interface (Chrome step); `popups`, `object`, `embed` (dropped); `frame` and `frameset` (stay dropped); stylesheets inside frames ([B11d](../ready/B11d-walker-reads-stylesheets.md) calls the same per-document reader).

## Target files

| File | Change |
|---|---|
| `packages/browser/src/walk.ts`, `getters.ts` | `walkFrame(document, frameId, depth)`; save `contentDocument` and `src` getters |
| `packages/browser/src/snapshot.ts`, `hooks.ts` | `SnapshotHooks.captureFrame`; call it for each pending request and stream its items |
| `packages/core/src/hooks.ts` | the `CaptureFrame` request gains `firstFreeFrame` |
| `packages/core/src/pack.ts` | none expected; confirm that a hook's frame items arrive after the parent's `nodes` and are read by frame id |
| `packages/harness/fixtures/frames-same-origin/` | (new) nested same-origin frames and one `srcdoc` frame, all readable; the sandboxed and not-loaded cases are unit tests on records, since the live page shows text that the file cannot |
| `packages/harness/test/snapshot-frames.test.ts` | (new) |
| `docs/agents/layout.md`, `packages/browser/README.md` | document |

## What it does (proposals)

- **Readable.** `contentDocument` through the saved getter is a `Document` whose `contentType` is `text/html`: allocate the next frame id, emit its `frame` record (`url` of that document, `compatMode`), then its `nodes`. The element op carries `childFrame`.
- **Unreadable.** `contentDocument` is null (cross-origin, or a sandbox without `allow-same-origin`): the walk still allocates a frame id, sets `childFrame`, and adds a pending request (frame id, resolved `src`) to its result. After the walk, `snapshot` calls the hook for each request. If it returns items, those are the frame. With no hook, or a hook that throws, nothing arrives for that id, and the serializer writes an unreadable frame with `frame-unreadable` (B9b: a missing entry). The request also carries `firstFreeFrame`, so a frame nested inside a hook's capture takes ids from there on; `CaptureFrame`'s request type in core gains that field.
- **Not loaded.** A document whose `URL` is `about:blank` while the `iframe`'s `src` resolves to something else has not loaded: treat it as unreadable, never as an empty page.
- **Depth.** Stop recursing past `limits.frameDepth` (default 8) without reading; the serializer writes those as unreadable.
- **Budget.** Elements and text of all frames share `limits.nodes`.
- **Order.** Frame records come before their own `nodes`, and a child frame's records follow the parent's `nodes` batch that names it.

## Steps

- [ ] Write `walkFrame` with the saved getters, check that the parent's saved getters read a child document in all three engines.
- [ ] Add the `captureFrame` member to `SnapshotHooks` (and the `hooks` parameter itself if B12b and B13 have not).
- [ ] Fixture `frames-same-origin`; end-to-end test; the `frames` fixture's `page` route test.
- [ ] A fake hook test: hand-written records for the middle frame make the saved file hold all three texts.
- [ ] Update docs.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `frames` fixture, `page` route, no hook | Top text only; the frame written empty; `frame-unreadable`; `partial` |
| Same fixture with a hook that returns the middle frame's records | Middle text present; the inner frame (origin A inside B) is `frame-unreadable` unless the hook supplies it |
| Same-origin frame two levels deep | Both read; text and order score 1 |
| `iframe srcdoc="<p>x</p>"` | Read (same origin as parent) |
| `sandbox` without `allow-same-origin` | Unreadable; hook called; else `frame-unreadable` |
| `loading="lazy"` frame never loaded | Unreadable; never an empty-page success |
| Frame past depth 8 | Not read; written unreadable |
| A frame whose `contentDocument` getter the page replaced | The saved getter is used (E10) |
| A frame that navigates during the walk | The walk finishes before any await; the records are one instant |
| Frame inside a shadow root | Read |
| `frameset` and `frame` | `element-dropped` (unchanged) |
| A hook that returns records with the wrong frame id | `INVALID_INPUT` from the packer |
| A hook that supplies a frame whose own nested frame uses ids from `firstFreeFrame` | No id collision; the nested frame is written |

## Acceptance criteria

`frames-same-origin` passes text, boxes, pixels, resources and the offline check (with the scan's depth limit of D31). The `frames` fixture's `page` route matches `fixture.json`. No frame is read twice.

## Tests

End-to-end in Chrome through the bundle plus unit cases for the walker (at least 15). Measures: text via the frame text reader, boxes (frames' boxes in their own coordinates, B5f), pixels, offline, scan. Planted fault: skip child frames and show the frame text score fail on `frames-same-origin`.

## Verification

```sh
node --test packages/harness/test/snapshot-frames.test.ts
make ci
```

## Docs to update

Plan sections 5.1 and 9.2; `docs/agents/layout.md`; `packages/browser/README.md`; B10's note that `captureFrame` is only typed.

## Risks and open questions

- **A cooperating cross-origin frame** could post its records to the parent. Not built; the plan gives cross-origin frames to the host.
- **Frames the early hook never covered** (`srcdoc`, `document.write`) run in realms the page may have tampered; the parent's getters read them, but a Proxy trick between realms was only tried in E10's one case.
- **Frame `url`** may hold credentials or tokens. The host needs the real address, so only what reaches the file or the report is cleaned ([B17](../ready/B17-source-address-cleaning.md)).
- **Not decided:** whether a not-loaded frame should wait; waiting is the Chrome step's (timeouts are unsupported in a page).

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

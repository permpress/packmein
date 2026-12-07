# C5b: Capture child frames, cross-origin ones included

> **B14 and B14a are done.** [B14](../done/B14-frames.md) built the in-page frame walk and its `captureFrame` hook. [B14a](../done/B14a-captured-frames-lose-nothing.md) added the frame identity (`parent` and `index`) to the request, settled the `src` loss and made an over-limit frame fail alone. Its record lists what this todo can rely on.

> **Decided 2026-12-06 (D113).** The owner chose 'Fold into C5b (Recommended)': a prerendered page that becomes the shown document gets the viewport in this todo (see the step on prerendered pages), as C3's record left open.

| Field | Value |
|---|---|
| ID | `C5b` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 7.1 and 9.4 (row C5b) |
| Depends on | C5a, C1b, B14, B14a |
| ADRs | None |
| Branch | `feat/c5b-cdp-frames` |
| PR title | `feat(cdp): capture child frames, cross-origin ones included` |
| Size | M (planned 340 lines with tests, 40 of them for `waitingForDebugger`; closed shadow roots are C5c) |
| PR | — |

> **Decided 2026-12-06 (D87, D89, D90).** D87: the owner chose 'Keep it on (Recommended)', so Chrome runs with `IsolateSandboxedIframes` on and a sandboxed frame is a target with its own session; the walk reads it there, and no code here assumes the feature is off. D89: the owner chose 'Yes, add it (Recommended)', so `Target` carries `waitingForDebugger` and the first step below adds it. We put the change here and not in a new small todo C1d, because C5b is the only reader of the field and 40 lines of type and test do not earn their own review round. D90: the owner chose 'Yes, a research todo (Recommended)': [E13](E13-page-crash-on-linux.md) finds why a crash on Linux never reached the tree (C1b), and its result may change the crash row below.

## Goal

Make the Chrome route capture every child frame, including frames of other origins and frames inside them. This is the part of the gate that says "nested cross-origin frames" (plan section 8), and the part where the `frames` fixture expects `losses: []` on the `chrome` route.

## Context

- Plan section 5.1: "attach to every frame ... resolve closed shadow roots, copy state". Hooks the host supplies: "open a closed shadow root, capture a child frame". `packages/core/src/hooks.ts`: `CaptureFrame` yields items for one frame. `packages/core/src/records.ts`: `ElementOp.childFrame?: FrameId` ties an `iframe` element to a frame record.
- `packages/harness/fixtures/frames/fixture.json`: the page route expects `frame-unreadable`; the `chrome` route expects all three texts and no loss. The page is on the first origin, the middle frame on the second, and the inner frame on the first again.
- [Clean getters (E10)](../../research/capture-engine/clean-getters.md) and [B10](../done/B10-page-walker-and-bundle.md): the shadow todo "adds a page-world hook for closed shadow roots, which must run before page code". [E2](../../research/capture-engine/hostile-round-trip.md): "the serializer cannot see a closed shadow root from page script".
- [E3](../../research/capture-engine/byte-retrieval.md): an isolated-world script read all seven local frames, including `srcdoc`, sandboxed and two nested, with scripts on or off.
- C1b: frames in other processes are targets with sessions; frames that share a process are not, and are read through their parent session.

## Scope

**In scope:** one capture per frame, each in its own isolated world on its own session. Frame numbers assigned by the host, and the `childFrame` links. A depth limit and a cycle guard. Frames that cannot be read (`frame-unreadable`). Hostile frame cases.

**Out of scope:** resource bytes for frames (C6a, C6b treat each frame's requests by session); scrolling inside frames (C4's limit); `srcdoc` frames the hook cannot cover beyond what E10 recorded.

## Target files

| File | Change |
|---|---|
| `packages/cdp/src/targets.ts`, `packages/cdp/test/targets.test.ts` | `Target.waitingForDebugger` and its tests (D89) |
| `packages/cdp/src/frames.ts` | (new) `FrameTree`, numbering, `captureFrames` |
| `packages/cdp/src/driver.ts` | call it; join the per-frame streams |
| `packages/harness/test/cdp-capture-frames.test.ts` | (new) `frames` fixture and hostile frame cases |

## Steps

- [ ] `waitingForDebugger` (D89): add `waitingForDebugger: boolean` to `Target` in `packages/cdp/src/targets.ts`. It is the value of `attachedToTarget.waitingForDebugger` when the target is added, and `false` once the tree has sent `Runtime.runIfWaitingForDebugger` for it. A target that attaches with `false` was not paused, so its first scripts may have run before the setup; the frame's entry in the report says "set up late" in its detail. Tests in `packages/cdp/test/targets.test.ts` (fake connection, also on Bun): the field is `true` at attach and `false` after the resume, and `false` from the start for a target that attached unpaused.
- [ ] Build the frame tree from `Page.getFrameTree` and from `Page.frameAttached` and `Page.frameDetached`; number frames in document order from 0 (the top). A frame in another process also has a session (C1b); a frame in the same process is read in its parent's session and its own context.
- [ ] For each frame, run the install script and the walk in that frame's own isolated world, as C5a does for the top. For a cross-origin frame this is a different session; the driver must never evaluate a frame's code in its parent.
- [ ] Link frames to elements with the frame identity of B14a. A request for the walk's frame `N` (which does not count an `iframe` in a closed shadow root the walk could not read) carries `parent` (the frame that holds the `iframe`) and `index` (its place among that frame's `iframe` elements, in the walker's visit order, shadow roots first). Ask CDP which element owns each Chrome frame (`DOM.getFrameOwner`), resolve it to an object in the parent's world, and compute the same index there with the walker's count, not a page query, so that the two agree for an `iframe` inside a shadow root. Match on `(parent, index)`; never on the address, which is empty for `srcdoc` and sandboxed frames and equal for twin frames. Test two `iframe` elements with the same `src`, and one `iframe` inside a shadow root.
- [ ] Owner lookup. Proposal: ask CDP which element owns each frame (`DOM.getFrameOwner`), resolve it to an object in the parent's world, and ask the walker's registry for its node number. B14 already marks `childFrame` in the walker's records, so no element-to-number map is needed; the lookup only has to find the index.
- [ ] Depth and cycles: stop at `limits.frameDepth` (default 8, D25 and D31); a frame past it is `frame-unreadable` with the loss, and the packer's own depth check is the second line. A frame list over 100,000 is a limit of core and not retested here.
- [ ] A frame whose session is gone, crashed or navigating when its turn comes is `frame-unreadable` with a loss `detail`; the capture goes on. A frame that finishes loading after the quiet wait is read as it stands, and C3's wait is not extended for it (stated, not silent: `detail` says "loaded late").
- [ ] Prerendered page (D113): when a prerendered page becomes the shown document, set the viewport on it, as C3's `applyPageSettings` does for the top page. C3 sets scripts off and the user agent on it (it is a `frame` target) but not the viewport. Test with a fake connection that a prerendered target gets the viewport command once it is shown.
- [ ] Tests: the `frames` fixture, then the hostile cases below.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `frames` fixture (A in B in A) | The `chrome` expectation: all three texts, `losses: []`, frame numbers 0, 1, 2 with the right parents, and the saved file passes the offline check |
| A cross-origin frame whose parent is itself cross-origin | Walked in its own session; text present |
| A sandboxed frame without `allow-scripts` | Read through its own session, because it is a target with `IsolateSandboxedIframes` on (D87); text present (E3 read sandboxed frames) |
| A frame that loads after the quiet wait | Read as it stands; loss detail "loaded late" |
| A frame that navigates between the quiet wait and its read | `frame-unreadable`, or the new document if the walk starts after the navigation; never a mix |
| A frame that crashes | `frame-unreadable`; the other frames are kept. On the Linux CI runner `Page.crash` was not seen by the tree within 20 s (C1b), so the read of each frame has its own time limit, and E13 may add what the tree can rely on |
| A target that attached with `waitingForDebugger: false` | Read; detail "set up late" (D89) |
| Frames nested 12 deep | Frames past `frameDepth` are `frame-unreadable`; no hang |
| An `iframe` with `srcdoc` | Read as a frame; `about:srcdoc` URL recorded without the content in the address |
| An `iframe` pointing at the page itself (a loop) | Depth limit ends it; the cycle is in the loss detail |
| An `iframe` of an address the egress policy blocks (C8d) | `frame-unreadable` plus the resource entry as `blocked`; the capture goes on |
| `<object>` or `<embed>` holding a document | Treated as a frame only if the walker and CDP say so; otherwise the packer's rules apply (dropped with a loss) |

## Acceptance criteria

The `frames` fixture meets its `chrome` expectation with the product client. Each hostile row has a test. The report's `frame-unreadable` entries name which frame and why. No frame is evaluated in the world of its parent.

## Tests

At least 8 cases in `packages/harness/test/cdp-capture-frames.test.ts`. Planted fault: read a cross-origin frame through the parent's session, and show that the nested-frame test fails.

## Verification

```sh
node --test packages/harness/test/cdp-capture-frames.test.ts
make ci
```

## Docs to update

`packages/cdp/README.md`, `docs/agents/layout.md`, plan section 9.4 and, if the frames todo changed the walker's shape, section 5.1.

## Risks and open questions

- **Crashes on Linux (D90).** C1b saw no crash event on Linux CI. Until [E13](E13-page-crash-on-linux.md) reports, count on a time limit per frame read, not on `Inspector.targetCrashed`. If E13 finds a reliable signal, use it and keep the limit as the second line.
- **Dependency on B14a.** The identity of a request is B14a's. If B14a changes its field names in review, adapt the linking step here.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

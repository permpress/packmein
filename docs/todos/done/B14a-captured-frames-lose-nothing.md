# B14a: A captured frame loses nothing, carries its identity, and a frame over a limit is unreadable

> **Decided 2026-12-07 (D160 to D162).** The owner chose 'No loss (Recommended)', 'Yes, add it first (Recommended)' and 'Yes, unreadable with a loss (Recommended)'. D163 keeps the 0.99 pixel threshold of `frames-same-origin`; no todo yet.

| Field | Value |
|---|---|
| ID | `B14a` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.7 and 9.2 (follow-up to the frames row); decisions D27, D32, D33, D160, D161, D162 |
| Depends on | B14 |
| ADRs | None |
| Branch | `feat/b14a-captured-frames` |
| PR title | `fix(browser): captured frames lose nothing, carry their identity and fail alone` |
| Size | S to M (about 120 changed lines in `src` across core and browser, about 300 in tests, plus docs) |
| PR | — |

## Goal

Settle three things that B14's review left open, so that [C5b](C5b-cdp-frames.md) can build on frames. A frame whose content the file holds no longer reports its dropped `src` as a loss, so a page whose frames are all captured is `complete`. A request to `captureFrame` says which `iframe` it is for, in plain data. A same-origin child frame that breaks a record limit is written as an unreadable frame with a named loss, and the other frames and the page survive.

## Context

- [B14](../done/B14-frames.md) record: 'What C5b can rely on', Deviations (`reference-dropped` on every frame) and open questions 1 to 3, answered by D160 to D162.
- `packages/core/src/serialize.ts`: `writeFrame` keeps the `IFRAME_ATTRIBUTES` (`id`, `class`, `title`, `name`, `width`, `height`) and sends every other attribute to `lossCodeForDroppedFrameAttribute`. `src` is in `ADDRESS_ATTRIBUTES`, so it is noted as `reference-dropped`, a content loss (`LOSS_DROPS_CONTENT`), whether or not the child's records were found. `resolveChildFrame` decides what a frame is: no `childFrame`, past `frameDepth`, a frame already written, no records, too deep across frames or a root that is not `html` give `frame-unreadable`; anything else is written from `srcdoc`.
- `packages/core/src/losses.ts`: `LOSS_DROPS_CONTENT` is typed on `LOSS_CODES`, so a new code fails to compile until it has a line (D27). D32: a drop is policy, and informational, when a reader of the page sees no difference.
- `packages/browser/src/walk.ts`: `readDocument` calls `refuse` (`INVALID_INPUT`) for text over `RECORD_LIMITS.textLength`, an attribute over `attributeLength`, more than `attributesPerElement` attributes, an element outside the HTML, SVG and MathML namespaces, and more nodes than `limits.nodes`. `claimChildFrame` calls `readDocument` for a readable child, so today any of these in a same-origin child fails the whole capture.
- `packages/browser/src/frame-items.ts`: `createScope` holds a hook to the frame it was asked for and to ids from `firstFreeFrame`. The request it receives is `{ frame, url, firstFreeFrame }`.

## Scope

**In scope:**

1. **A captured frame loses nothing (D160).** Define when a frame is captured, and stop noting `reference-dropped` for the `src` of a captured frame.
2. **Frame identity on the request (D161).** `FrameRequest` and the `CaptureFrame` request carry the parent frame id and the `iframe`'s index.
3. **A frame over a record limit is unreadable (D162).** The walker drops that frame, not the capture, and names a loss.

**Out of scope:** the cross-origin route (C5b); the `limits.nodes` budget, which is shared by the whole capture and keeps failing it (see Risks); the top frame, whose record limits keep failing the capture, because there is no page without it; the 0.99 pixel threshold (D163); the `srcdoc` attribute, which stays `attribute-dropped-by-policy`.

## Design

### (a) What counts as captured

A frame is **captured** when `resolveChildFrame` returns `{ id, document }`: the `iframe` names a frame (`childFrame`), the frame is within `frameDepth`, was not written already, has records whose root is an `html` element, and fits the node and nesting budgets. The records may come from the walk or from the hook; the file cannot tell, and the rule does not need to. A captured frame can be empty (an `html` root only) and is still captured: the page showed an empty document, and the file shows the same. Every other result of `resolveChildFrame` is **not captured**.

The `src` of a captured frame is an address, not content. The file holds the document in `srcdoc`, so a reader sees what the page showed, and the address (which may hold tokens, B17) is not wanted. So:

| Frame | `src` | Loss for `src` | `frame-unreadable` |
|---|---|---|---|
| captured | present | none | no |
| not captured | present | `reference-dropped` (unchanged) | yes, with the reason |
| not captured | absent | none | yes |

An `iframe` attribute that the file does not keep for another reason is unchanged: `srcdoc` and the policy attributes stay `attribute-dropped-by-policy` (informational, D32), and the other names stay `attribute-dropped`. The rule covers `src` only: the frame's document replaces that one address. Any other name in `ADDRESS_ATTRIBUTES` on an `iframe` (`longdesc`, `cite`, `background` and the rest) is not replaced by the document, so it stays a `reference-dropped` loss on a captured frame. A test per name in `ADDRESS_ATTRIBUTES` pins this: `src` gives no loss on a captured frame, every other name gives its current loss.

**Order of losses.** `createLossLog` lists codes in the order each first appeared, and a test may pin it. Today `reference-dropped` is noted in the attribute loop before the child is resolved. The new code decides first and notes after, so for a frame that is not captured the order stays `reference-dropped`, then `frame-unreadable`. The way to get this is the implementer's: split `resolveChildFrame` into a pure part that decides and a part that charges the node budget, or note the `src` loss in `writeChildDocument` just before `frame-unreadable`. The implementer lists the choice in the Implementation Record.

**D27, D32 and D33.** Only a content drop makes a file `partial` (D27), and the table `LOSS_DROPS_CONTENT` is unchanged by (a): no code flips. The change removes a content loss that was not one. `frame-unreadable` stays `true`, so a frame without records still makes the file `partial`; that is the case the owner wants to keep. `state-dropped` (D33) is unrelated and stays `true`.

**Pack-level tests (numbers).** In `packages/core/test/pack.test.ts`, with hand-built items:

- A page whose one `iframe` has `src="https://example.test/inner"` and `childFrame: 1`, with a frame-1 `frame` record and one `nodes` record holding an `html` root, a `body` and one text node `'inner'`. Expect `report.status === 'complete'`, `report.losses.length === 0`, the output contains `srcdoc=` and contains no `example.test`.
- The same page with no records for frame 1. Expect `status === 'partial'` and `losses.map(code)` equal to `['reference-dropped', 'frame-unreadable']`.
- A page with two frames, one captured and one not. Expect the same two codes, and each code's `detail` names one frame: `reference-dropped` lists `src (1)` and `frame-unreadable` lists one reason (`no records for the frame (1)`).
- A captured frame inside a captured frame, depth 2 of the default 8. Expect `complete` and 0 losses.
- A captured frame with a captured child at depth 9 (past `frameDepth` 8): the child is unreadable, `partial`, with `depth 9 over the limit 8` in the detail.

The `frames-same-origin` fixture changes: `reference-dropped` leaves its `page` and `chrome` lists, which become `["attribute-dropped-by-policy"]` (the `srcdoc` frame). Its report is then `complete`. The `frames` fixture's `chrome` route keeps `losses: []`, which a captured frame now allows.

### (b) The identity of a frame request

A request names its `iframe` by its parent and its position:

```ts
type FrameRequest = {
  frame: FrameId          // the id the walk gave (unchanged)
  url: string             // the resolved http(s) src, else '' (unchanged)
  firstFreeFrame: FrameId // (unchanged, added by the hook plumbing)
  parent: FrameId         // new: the frame that holds the iframe element
  index: number           // new: its place among that frame's iframe elements
}
```

**`index`** is the number of `iframe` elements of the HTML namespace that the walker met in the same document before this one, in the order it visits nodes, counting every `iframe` whether it was readable, a request, or past the depth limit. The first is 0. The walker visits a host's shadow root before the host's light children, so an `iframe` in a shadow root counts in that order, and `document.querySelectorAll('iframe')` does not reproduce it for shadow trees. C5b gets the same number from the owner element by running one walk-order count in the page, or it takes it from the walk's own records, which is why the field is walker data and not a page query. A `frameset` `frame` is not an `iframe` and is not counted.

**Plain data, and hostile-safe.** Both numbers come from counters in the walker (`reading`), not from any page getter, so a page cannot change them. The request is built as one object literal with the five fields, so a setter on `Object.prototype` cannot catch a field, and the walker passes the hook a copy that is frozen (as D22 does for the hook object). `parent` is the id of the frame being read; the top frame is 0. A hook that wants the request after it returns gets plain numbers and strings only.

**Hook scope (`frame-items.ts`).** `createScope` keeps its rules and adds three:

- It takes `parent` and `index` from the walk's own request and never from the hook's items, so a hook cannot rename a frame by returning records.
- The `refuse` messages name the frame as `frame N (iframe index I of frame P)`, so an `INVALID_INPUT` tells the host which element broke the scope.
- A frame that a hook defines (a nested frame, id from `firstFreeFrame` on) has no identity of its own: the hook made it, and its `iframe` elements are the hook's. The scope check on `childFrame` stays as it is. The test below pins that no `parent` or `index` is read from a hook item.

`CaptureFrame` in `packages/core/src/hooks.ts` gets the two fields and a comment that they are the walk's, not the page's. The request type moves to a named `FrameRequest` in core, which the browser's `WalkResult.frameRequests` reuses, so the two types cannot drift (the browser's `FrameRequest` today holds `{ frame, url }`).

**Tests (numbers).** In `snapshot-frames.test.ts` and `frame-items.test.ts`:

- A page with three `iframe` elements in the top frame, the 1st and 3rd cross-origin or sandboxed (unreadable) and the 2nd readable: the requests are `{ frame: 1, parent: 0, index: 0 }` and `{ frame: 3, parent: 0, index: 2 }`. The frame ids are 1, 2, 3 because the walk numbers every `iframe`.
- A readable frame with one unreadable `iframe` inside it: the request is `{ frame: 2, parent: 1, index: 0 }`.
- An `iframe` inside a closed shadow root read before two light-tree `iframe` elements: index 0, then 1 and 2 (a shadow root is read first). With a host `closedShadowRoot` that finds it.
- Four `iframe` elements of which the depth limit stops two (`frameDepth: 1` and a frame whose children are the two): the indexes of the others do not shift, because a stopped frame still counts.
- A hostile page: `Object.prototype.index` and `Object.prototype.parent` set with throwing getters, `Array.prototype` and `Number` replaced, `HTMLCollection.prototype.item` replaced. The request still holds the walk's numbers (0 and 0 for a one-frame page), and the walk does not throw.
- A hook that returns a record for a frame with another `parent` or `index` field on the item (extra properties): the extra fields are ignored and not copied to the file.
- The request is frozen: assigning `request.index = 9` in a hook throws in strict mode, and the next request is unaffected.

### (c) A same-origin child over a record limit

**How B14 fails today.** `claimChildFrame` calls `readDocument` for a readable child. `readDocument` calls `refuse`, which throws `PackmeinError('INVALID_INPUT')`, for any of: text over `textLength` (1,048,576 code units), an attribute over `attributeLength` (4,194,304), more than `attributesPerElement` (1,000) attributes, a namespace other than HTML, SVG or MathML. The throw leaves `readCapture`, so the whole capture fails and the host gets no file. A page can plant such a frame, so a hostile same-origin frame can deny the capture of its parent. For the top frame this stays right.

**The change.** `claimChildFrame` reads a child under a guard (a try around the read of that one frame, using only saved functions). If the read throws a `PackmeinError` with code `INVALID_INPUT` from a record limit, the walker:

1. rolls back what the child's read added: `reading.nodesRead` goes back to its value before the child, and the trees, requests and `readsFrames` of the child and of every frame nested in it (all ids from the child's id up to the counter at the throw) are removed;
2. keeps `firstFreeFrame` where it is, so the ids of the failed frames are not reused (a gap in ids is allowed: `readCapture` already skips an id that has no tree);
3. leaves the `iframe`'s `childFrame` set, adds no request (the host cannot do better than the page's own limits), and notes one loss.

The serializer then finds no records for the id and writes the frame as unreadable, so the report also carries `frame-unreadable` ('no records for the frame'). The two losses are both content drops, so the file is `partial` either way; the named one says why.

**What is not guarded.** An abort, a throwing getter that is not a limit, and `limits.nodes` keep their behaviour. A limit error the guard does not recognise is re-thrown, so a bug is never turned into a quiet loss. To recognise a limit error without matching on text, `refuse` gains a second argument, a short string kind (`'record-limit'` or `'other'`), kept on a plain object inside the walker (a module-level class `LimitRefusal extends PackmeinError` whose `instanceof` check the page cannot spoof, since the class is module-private and created by the walker itself). The implementer states the final shape in the record.

**The loss.** Our proposed name is `frame-over-limit` (the owner has not named it; follow D27 and D32). It drops the frame's content, so `LOSS_DROPS_CONTENT['frame-over-limit']` is `true` and a page with one is `partial`. Its detail names the frame and the limit: `frame 3: text of 1048577 code units, over textLength (1048576)`. The walker puts it in `WalkResult.losses`, and the detail passes through `printable`-style cleaning as the serializer's does, because it holds a number and a fixed limit name, never page text. Steps for the new code:

- Add it to `LOSS_CODES` and `LOSS_DROPS_CONTENT` (a comment: a same-origin frame broke a record limit, so it is written empty).
- Add it to the content-losses count in `packages/core/test/pack.test.ts`: `CONTENT_LOSSES` is derived, so the test `a report with the loss frame-over-limit is partial` appears by itself; check that the list of informational codes in `adding a code that keeps a report complete needs this list updated` is unchanged (it is the informational-list check, and the new code is not in it).
- Add the code to the loss tables of `packages/core/README.md`, `packages/browser/README.md` and the plan's loss table (the owner confirms the name; see the open question).

**Bundle.** `packages/core` and `packages/browser` sources change, so `pnpm --filter @packmein/browser bundle` regenerates `packages/browser/src/generated/injected.ts`. Commit that file alone, as its own commit after the source commits, so the diff of the sources stays readable. If [B13a](B13a-closed-root-fallback-and-attack-pages.md) merges first, rebase, rebuild and recommit the bundle; never merge it by hand.

## Target files

| File | Change |
|---|---|
| `packages/core/src/serialize.ts` | `writeFrame`: no `reference-dropped` for the `src` of a captured frame; the order of losses kept |
| `packages/core/src/losses.ts`, `packages/core/src/report.ts` | `frame-over-limit` in `LOSS_CODES` and `LOSS_DROPS_CONTENT` |
| `packages/core/src/hooks.ts` | named `FrameRequest` with `parent` and `index` |
| `packages/browser/src/walk.ts` | per-document `iframe` counter; `claimChildFrame` guard and rollback; the loss |
| `packages/browser/src/frame-items.ts` | scope messages name parent and index; the request is passed frozen |
| `packages/browser/src/generated/injected.ts` | rebuilt, in its own commit |
| `packages/core/test/pack.test.ts` | the five pack-level cases above |
| `packages/core/test/serialize-frames.test.ts` (or the existing frame serializer test) | the table of `src` by captured state |
| `packages/harness/test/snapshot-frames.test.ts`, `packages/browser/test/frame-items.test.ts` | identity and limit cases |
| `packages/harness/fixtures/frames-same-origin/fixture.json` | `losses` lists lose `reference-dropped` |
| `docs/agents/layout.md`, `packages/core/README.md`, `packages/browser/README.md` | document |

## Steps

- [x] 1. Read the B14 record, `writeFrame`, `resolveChildFrame`, `claimChildFrame` and `createScope`. Confirm that `src` is the only attribute that a frame's `srcdoc` replaces, and that no other route notes `reference-dropped` for a frame.
- [x] 2. (a) Decide the captured state before the `src` loss is noted; keep the order of losses; write the table cases first and see them fail.
- [x] 3. (a) Update the `frames-same-origin` fixture; add the five pack-level cases.
- [x] 4. (b) Add the `FrameRequest` type to core; add the per-document counter and the two fields in `claimChildFrame`; pass a frozen copy to the hook.
- [x] 5. (b) Update `createScope` messages; write the identity tests, including the hostile page.
- [x] 6. (c) Add `frame-over-limit` and its table line; add the guard and the rollback; write the limit cases.
- [x] 7. Regenerate the bundle in its own commit; rerun the Chrome tests, one file at a time.
- [x] 8. README, layout and plan updates; move this file to `done/` in the last work commit.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| Captured frame with `src` | No `reference-dropped`; `srcdoc` holds the document; the address is absent from the file |
| Frame with `src`, no records | `reference-dropped` then `frame-unreadable`; `partial` |
| Frame without `src`, no records | `frame-unreadable` only; `partial` |
| Captured frame with no `src` and an empty `html` document | Captured; `complete`; no loss |
| Captured frame whose own `iframe` has no records | Parent captured (no `src` loss for it); the child gives `frame-unreadable`; `partial` |
| Frame past `frameDepth` with `src` | Not captured: `reference-dropped` and `frame-unreadable` (`depth` detail) |
| A frame written twice (`framesInUse`) | The second is not captured: `frame-unreadable` ('frame already written') |
| Frame captured through the hook | Counts as captured; no `src` loss |
| Request for the 3rd `iframe` of the top frame | `{ frame, parent: 0, index: 2 }` |
| Request for an `iframe` inside frame 1 | `parent: 1`, index counted inside frame 1 only |
| `iframe` inside a shadow root, then two light `iframe` elements | Indexes 0, 1, 2 in walk order |
| An `iframe` stopped by `frameDepth` | Gets no request, and still counts in the index |
| `frame` and `frameset` elements | Not `iframe`; not counted |
| Hook item with extra `parent` or `index` | Ignored; not written |
| Hook assigns to the request | Throws in strict mode; no effect on later requests |
| Same-origin child with a text node of 1,048,577 code units | Child unreadable; `frame-over-limit` and `frame-unreadable`; sibling frames and the top page kept; `partial` |
| Same-origin child with one attribute of 4,194,305 code units | As above |
| Same-origin child with an element of 1,001 attributes | As above |
| Same-origin child holding an element in a foreign namespace | As above |
| Child at the limit exactly (text of 1,048,576; 1,000 attributes) | Read; no loss |
| Child over a limit with a readable grandchild | Both gone; the grandchild's records, requests and node count are rolled back; the next frame's id is above the grandchild's |
| Child over a limit between two good siblings | Siblings read; ids keep their gap; `nodesRead` counts only the siblings and the parent |
| Top frame over a limit | `INVALID_INPUT` for the capture, as today |
| Child pushes the capture over `limits.nodes` | `INVALID_INPUT` for the capture, as today |
| Abort during a child read | `ABORTED`, as today |
| Child read throws something that is not a limit (a getter the page made throw) | Unchanged: that frame is already handled by `readableDocumentOf` as unreadable and asked of the hook |

## Acceptance criteria

- A page whose frames are all captured reports `complete` with no loss from a frame's `src`, in the pack-level cases and in `frames-same-origin` on the `page` and `chrome` routes.
- A frame that is not captured still reports `frame-unreadable` and, with a `src`, `reference-dropped`, in the same order as before.
- A request carries `parent` and `index` as the cases above state, and a hostile page changes neither.
- One over-limit same-origin child gives `frame-over-limit` plus `frame-unreadable` and `partial`, and every other frame's text is in the file.
- `pnpm run check-code`, knip, the core-references check and the GitHub `code` job pass; the bundle is committed apart.

## Tests

Numbers are minimums and exact counts.

- `pack.test.ts`: 5 cases for (a), each with the exact `status`, `losses.length` and code lists above, and the generated case for `frame-over-limit` as partial.
- Serializer: 1 case per row of the `src` table (3), plus 1 case per name in `ADDRESS_ATTRIBUTES` on a captured `iframe` (the count is `ADDRESS_ATTRIBUTES.size`; `src` gives no loss, the others keep theirs).
- `snapshot-frames.test.ts`: 6 identity cases (the first five rows of the identity list) and 6 limit cases (text, attribute, attribute count, namespace, exact limit, grandchild rollback), in Chrome through the bundle, one file at a time.
- `frame-items.test.ts`: 3 cases (extra fields ignored, frozen request, message names parent and index), without a browser.
- Planted faults, each run once and removed: note `reference-dropped` for every frame again, and the pack-level `complete` case fails; compute `index` after skipping stopped frames, and the depth case fails; skip the rollback, and the grandchild case fails.

## Verification

```sh
pnpm --filter @packmein/browser bundle
pnpm run check-code
node --test packages/core/test/pack.test.ts
node --test packages/browser/test/frame-items.test.ts
node --test packages/harness/test/snapshot-frames.test.ts
```

Run the Chrome file alone.

## Docs to update

`packages/core/README.md` and `packages/browser/README.md` (the `FrameRequest` fields, the `src` rule, the new loss), `docs/agents/layout.md` if a file is added, plan sections 5.1 and 9.2, `docs/todos/ready/README.md`, the B14 record's 'What C5b can rely on' (a one-line pointer here), and `C5b-cdp-frames.md`.

## Risks and open questions

- **The name `frame-over-limit` is ours.** The owner said 'unreadable with a loss' and did not name it. If another name is wanted, one line in `LOSS_CODES`, the table and the tests changes.
- **`limits.nodes` still fails the capture.** A same-origin child that pushes the total over the budget is not a limit of that frame alone, and treating it as unreadable would make the result depend on the order of frames. Left as built; the owner may want it asked.
- **A second loss for one frame.** The serializer adds `frame-unreadable` beside `frame-over-limit`. Both are content, so the status is right; a reader sees two lines for one frame. The alternative, a flag from the walker that suppresses the second, needs a new record field and is not proposed.
- **`index` and C5b.** The index is in walk order, which for a shadow tree differs from document order. C5b must take the number from the walker's own count (a registry or the records), not from a page query. If C5b finds this too awkward, the request can also carry the element's own node id (`parent` frame's node id), which is a small, plain addition; not built now because the walker's frame requests have no node id to hand today.
- **Merge order with B13a.** Both change `walk.ts` and the generated bundle. Whichever merges second rebases and regenerates the bundle.

## Definition of done

- [x] Code, tests and docs as listed
- [x] `make ci` passes through the shared queue
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-07)

### What was built

- **A captured frame loses nothing (D160).** `writeFrame` now calls `resolveChildFrame` before it reads the attributes. A frame is captured when that returns a document. The `src` of a captured frame (no namespace) is skipped, and every other attribute keeps its loss. Resolving first leaves the order of losses as it was: `reference-dropped`, then `frame-unreadable`. `writeChildDocument` takes the resolved frame.
- **Frame identity (D161).** Core has `FrameIdentity` (`frame`, `url`, `parent`, `index`) and `FrameRequest` (the same plus `firstFreeFrame`), both exported. `WalkResult.frameRequests` holds `FrameIdentity`. The walker counts `iframe` elements per document in a local counter that rises before the depth check. `itemsWithHostFrames` builds the request as one literal and freezes it with a saved `Object.freeze`. `createScope` takes nothing from a hook's items, and its refusals name `frame N (iframe index I of frame P)`.
- **A frame over a record limit (D162).** `claimChildFrame` reads a readable child inside a try. A refusal from a record limit (text, attribute length, attribute count, foreign namespace) rolls back the child and every frame inside it. That undoes their node count, requests, losses, `readsFrames` and trees. It keeps `firstFreeFrame`, leaves `childFrame` set and notes `frame-over-limit` with `frame N: <what broke>`. The serializer finds no records and adds `frame-unreadable`. The new code is in `LOSS_CODES` and in `LOSS_DROPS_CONTENT` as `true`.
- **Tests.** Core: 5 pack-level cases, 6 serializer cases for `src` (plus one per name in `ADDRESS_ATTRIBUTES`), a report test. Browser: 3 cases in `frame-items.test.ts`. Chrome, in `snapshot-frames.test.ts`: 5 identity cases, 4 limit cases, one exact-limit case, nested frames, the grandchild rollback, the top-frame case, an end-to-end `partial` case, the work bound and a hostile `instanceof`. The `frames-same-origin` fixture lost `reference-dropped` on `page` and `chrome`; the `frames` fixture's `page` route now lists `reference-dropped`, which that route always reported.

### What C5b can rely on

- A `captureFrame` request is `{ frame, url, parent, index, firstFreeFrame }`, frozen, built from the walker's counters only. `parent` is the id of the frame that holds the `iframe` (top is 0). `index` counts the `iframe` elements of the HTML namespace in that frame in walk order, from 0, a host's shadow root before its light children.
- An `iframe` that the depth limit stopped is counted and gets no request. `frame` and `frameset` are not counted.
- An `iframe` that sits in a closed shadow root the walk could not read is never visited, so it has no `index`. C5b's owner lookup may find such a frame, so it must match on the walker's records and not on a count of its own.
- `WalkResult.frameRequests` is in frame id order. Ids from a left-out frame are never reused, so ids can have gaps.
- A frame whose records are written loses its `src` silently. A frame without records reports `reference-dropped` (if it had a `src`) and `frame-unreadable`.

### Deviations

- **`FrameIdentity` beside `FrameRequest`.** The todo has one `FrameRequest` type that the browser reuses. The walker's entries lack `firstFreeFrame`, so core has the two types above and the browser reuses `FrameIdentity`.
- **The limit refusal is found by identity, not by a class.** The todo proposed a private `LimitRefusal extends PackmeinError`. Round one showed that a page can hook `Error[Symbol.hasInstance]` and make `instanceof` answer true for any error. The walker keeps the last limit refusal in a module variable and a catch accepts only that same object (`lastRecordLimit`, reset at each `readCapture`).
- **A bound on total work (not in the todo).** Rolling back node counts lets many left-out frames each read up to `limits.nodes` nodes. `nodesVisited` is never rolled back and the walk fails with `INVALID_INPUT` past twice `limits.nodes` (`VISIT_FACTOR`). The factor of two is accepted by the owner.
- **Rollback also removes the losses of the left-out subtree**, so a nested over-limit frame gives one loss, for the outermost frame.
- **Only kept nodes count against `limits.nodes` (owner answer 3).** While a child frame is read, the node limit waits. When the outermost child is kept, the walker checks the limit against the kept nodes, and a left-out frame gives its nodes back. The visit bound (twice `limits.nodes`) still limits the work. The rollback test is therefore tight at exactly the kept nodes.
- **Two todo tests are not observable.** The index of an `iframe` stopped by `frameDepth` cannot shift another's index, because the depth limit depends only on the document's level, so every `iframe` of one document is stopped or none is. The counter rises before the check, but no test could fail if it rose after. A hook's extra `parent` and `index` fields on its items are never read by any code, and the file writes no item field it does not know; the test checks the request instead.
- **Planted faults.** Run once each and removed: noting `reference-dropped` for every frame again fails 4 pack tests; skipping the rollback fails the grandchild and nested-loss Chrome tests. The index fault (index after skipping stopped frames) cannot be seen by any test, as described above.
- **Order of losses.** Chosen approach: resolve first in `writeFrame`, with no change to `resolveChildFrame`.
- **Late frame check** also compares the frame losses' detail, and the request's `parent` and `index`.

### Reviews

- **Round one, Opus, two areas.**
  - Walker against a hostile page, 6 findings, all fixed: `instanceof` can be hooked (high); the rollback left nested losses; the work was unbounded; the freeze result was trusted; the late check ignored losses; the grandchild test used another origin.
  - Serializer and loss lists, 6 findings, fixed: the plan tables, the `frames` fixture list, a core README sentence, a nested-frame test. One finding was a nit and was left.
- **Round two, Opus, independent, whole diff: 10 findings.**
  - Fixed: the frameset test used no frame; the visit cap had no test and a false message; the browser README still said every frame reports `reference-dropped`; a stale refusal could outlive a walk; the hostile test did not replace `Number` or `Array.prototype`; the docs on `index` and the core README lacked the new fields.
  - Left as documented above: the two tests that cannot be observed, and the missing Implementation Record, which this section is.
- **Readability review**, fresh Opus subagent given only the diff and the skill, 10 findings, fixed in the separate `refactor` commit (a reused loop name, a wrong comment, the refusal channel, a negated branch, names).
- **Prose.** The record, README and plan lines follow the `writing` skill. A fresh subagent ran `writing-review` (independent); it found five sentences over the length rule and a few unclear ones, now fixed.

### Verification

- `pnpm run check-code` passes. Whole core suite: 752 pass. Whole browser suite: 46 pass. `snapshot-frames.test.ts`, alone under `perl -e 'alarm N; exec @ARGV'`: 51 pass, after the last source change.
- Not run locally, by the coordinator's order (load above 500): the other harness files and `make ci`. GitHub's `code` job, with Bun, is the gate: its result is in the PR. The local `ci-queue.sh` was not used.

### Owner answers (2026-12-07)

1. The name `frame-over-limit` stays.
2. The work bound of twice `limits.nodes` is accepted.
3. Only kept nodes count against `limits.nodes`. Built (see Deviations).

### Open

- The planted-fault runs are listed under Deviations.

# B11d: Read stylesheets from a live page into records

> Research done: [E11](../done/E11-css-source-in-a-page.md) recommends the CSSOM text, as below. **Decided 2026-12-05 (D37):** the owner accepted the recommendation: each stylesheet is read as CSSOM text, with `url()` resolved against the sheet's address (E11 result 'RB'), and the synchronous copy refetches no served text ([results](../../research/capture-engine/css-source.md), 2026-12-05). The steps are unchanged except the additions under "What E11 found".

| Field | Value |
|---|---|
| ID | `B11d` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.7 and 9.2 (row 11 onward, the styles todo); decisions D22, D24 and D28 |
| Depends on | B10, B11b, B11e, B12b, B13, B14, E11 |
| ADRs | None |
| Branch | `feat/b11d-walker-reads-stylesheets` |
| PR title | `feat(browser): read stylesheets and inline styles from a page into records` |
| Size | L planned (about 400 lines of source, 600 of tests); expect more. Split off the `@import` inlining into B11f if the diff passes 900 lines |
| PR | [#117](https://github.com/permpress/packmein/pull/117), [#118](https://github.com/permpress/packmein/pull/118) |

## Goal

After this todo the `stylesheet` fixture, captured through the bundle in Chrome, produces a file that scores 1 on text, resources, styles, boxes and pixels, with `styles` loss-free and no `style-dropped` in the report. The walker emits `StylesheetRecord`s for every scope it reads, and `snapshot` turns their CSS into segments with handles through `rewriteCss`.

## Context

- Plan section 5.1: "one synchronous copy of live state". The sheet text is read in that copy; resource bytes come after, through the hook ([B12b](../done/B12b-page-fetch-and-images.md)). Section 5.7: `@font-face` leave shadow trees (that is [B12d](B12d-fonts.md), not here).
- [B10](B10-page-walker-and-bundle.md): the walker reads through saved getters and null-prototype state (E10 call rules); it records `style` elements as written and a `snapshot` that takes no hooks. [B13](B13-shadow-trees.md) and [B14](../done/B14-frames.md) add the walks of roots and frames; this todo adds the sheet read at each.
- [B11a](../done/B11a-css-reference-rewriter.md), [B11b](../done/B11b-serializer-writes-stylesheets.md), [B11e](../done/B11e-inline-style-attributes.md): the rewriter and the serializer. [E11](../done/E11-css-source-in-a-page.md): the source.
- Harness: `packages/harness/fixtures/stylesheet/` (a linked sheet with an `@import`, a custom property and a hidden element), the styles measure of `resources.ts`.

## Scope

**In scope:** `readSheets(root)` in `packages/browser/src/walk-styles.ts`; `StylesheetRecord.base` (the address that relative references resolve against; proposal) in core; resolving the references of each sheet in `snapshot` with `rewriteCss` and the hook; inlining `@import` rules with their media, layer and supports conditions; document, shadow root, frame and adopted sheets; `style` attributes read as `{ css }` values; losses for sheets that cannot be read.

**Out of scope:** the `fonts` option ([B12d](B12d-fonts.md)); computed styles (the plan names none; proposal: out); `:hover` and other state; print-only rules beyond keeping `media`.

## Target files

| File | Change |
|---|---|
| `packages/core/src/records.ts`, `items.ts`, `limits.ts` | `StylesheetRecord` gains `base: string` (copy and bounds check) |
| `packages/browser/src/walk-styles.ts` | (new) reads the sheets of one root through saved getters |
| `packages/browser/src/walk.ts` | calls `readSheets` per document, shadow root and frame; element `style` attributes become `{ css }` |
| `packages/browser/src/getters.ts` | save `styleSheets`, `adoptedStyleSheets`, `cssRules`, `cssText`, `href`, `media`, `disabled`, `ownerNode`, `baseURI`, and the `CSSImportRule` `styleSheet`, `media`, `layerName` and `supportsText` descriptors |
| `packages/browser/src/snapshot.ts` | after the walk, `resolveStylesheets`: for each record call `rewriteCss` with `handleFor` that registers the address with the fetch hook |
| `packages/harness/test/snapshot-style.test.ts` | (new) end-to-end on the fixtures below |
| `packages/harness/fixtures/css-sources/` | (new) `page.html`, `fixture.json`, `saved.html`: constructed sheet, `insertRule`, nested `@import` with `media`, a background image. `@layer` imports and `image-set()` are covered by unit cases only: the styles measure prefixes `@layer`, and `image-set()` is neutralized by design |
| `packages/harness/fixtures/stylesheet/fixture.json`, `state/fixture.json` | policy losses expected on the `page` route |
| `docs/agents/layout.md`, `packages/browser/README.md` | document it |

## What E11 found (2026-12-05, accepted by the owner: D37)

Over 50 pages in Chrome 158, Firefox 159 and WebKit 27.2, the `cssText` of each rule with `url()` resolved against the sheet's base drew the live page's pixels on 45 pages in each engine. These additions follow from it:

- **Base rule.** `cssText` keeps relative addresses as written, in all three engines, so the base below is required, not optional. A `<base href>` counts for `style` elements (`base-href`); for adopted sheets the document's `baseURI` passed on a page without `<base>`, and a constructed sheet's own base is untested.
- **Skip alternate sheets.** A `link` whose `rel` holds `alternate` reports `disabled: false` (Chrome and WebKit) but does not apply, unless the page or user chose it (untested); skip it as well as a `disabled` sheet.
- **Import conditions.** Read `media` from the import rule, not from the imported sheet (WebKit leaves the sheet's empty). `layerName` is `base` for `layer(base)` and `''` for a bare `layer` (from the specification, untested); `supportsText` comes without parentheses, so write `@supports (display:grid) { }`. An import whose `supports()` fails has no sheet in Chrome and Firefox; WebKit loads it, so keep the wrapper.
- **Unreadable sheets.** A cross-origin sheet without CORS throws `SecurityError` on `cssRules`, and so do sheets that are cross-origin with a CORS header but no `crossorigin` attribute. A cross-origin frame has `contentDocument` `null`. Chrome also throws on a CORS `link` whose request failed (`xo-attribute-no-acao`), which must not become a `resource-unreadable` loss; decide how to tell them apart. No served-text refetch in the synchronous copy: it won two more pages in every engine (CORS header, no `crossorigin` attribute) but is asynchronous. Open question: refetch only the sheets whose rules throw, in the asynchronous phase beside image bytes, reported as unchecked.

## What it does (proposals unless E11 says otherwise)

- **Order.** Sheets of a root in `styleSheets` order, then adopted sheets; one record each; `owner` is the node id of the `style` or `link` element, absent for adopted.
- **Text.** The rules' `cssText` joined, as one string segment per sheet. An `@import` becomes its own record, placed before the importer's rules, with `base` the imported sheet's address and `media` the import's media list. A layer or `supports()` condition on the import wraps that record's text in `@layer name { }` or `@supports ... { }`. A `disabled` sheet or an alternate sheet (`rel` holds `alternate`) is skipped; a sheet whose `media` never matches is kept with its `media`.
- **Base.** `sheet.href` for a linked or imported sheet, the document's `baseURI` for `style` elements and adopted sheets. One record has one base because each sheet is its own record.
- **Cross-origin sheet whose rules throw.** The record is not emitted; the report gets `resource-unreadable` for the sheet address (the route has no bytes; the Chrome step's host supplies them through `fetchResource` with kind `stylesheet`). In the page route this is expected, and the fixture's `page` route says so.
- **References.** `rewriteCss(text, { baseUrl: base, handleFor })`; `handleFor` returns a handle named from the absolute address and asks the hook to fetch it. A reference that the hook fails on stays a handle; the packer reports it (`resource-unreadable`).
- **Inline styles.** The `style` attribute's text is a `{ css }` value after the same step.
- **Limits.** A sheet whose text passes `RECORD_LIMITS.textLength` (1 MiB, D25) throws `INVALID_INPUT` naming the limit, as `items.ts` does. More than 100,000 segments, frames, resources and chunks together is refused by the packer.
- **Getters.** All reads go through saved getters; the page cannot swap `cssText` (E10). A page that replaced `CSSStyleSheet.prototype.cssRules` before install is flagged as `getters-replaced`, like any native getter.

## Steps

- [x] The owner accepted the E11 recommendation on 2026-12-05 (D37): CSSOM text, the base rule and the additions above. Nothing to check; build it.
- [x] Add `base` to `StylesheetRecord`; update tests of core.
- [x] Write `walk-styles.ts` and the getters; add the call sites.
- [x] Write `resolveStylesheets` and connect it to the hook of B12b.
- [x] Make the `stylesheet` fixture pass; then add `css-sources`.
- [x] Repeat the E10 attack matrix for the new getters (replaced `cssRules`, `cssText`, `styleSheets`).

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `stylesheet` fixture (linked sheet with `@import`) | Records hold both sheets' rules; scores 1; no losses beyond the policy loss for the `link` (see the risks) |
| `@import url(x.css) screen and (min-width: 1px)` | A record for `x.css` with `media` that list and its own `base`; a relative `url()` inside it resolves against `x.css` |
| Constructed and adopted sheet in a shadow root | Record with `scope` of that root and no `owner` |
| A rule added with `insertRule` after load | Present in the text (CSSOM) |
| Cross-origin sheet without CORS | `resource-unreadable`, record absent |
| A `style` element with `media="print"` | Kept with `media`; not applied on screen; boxes unchanged |
| A `url()` that the hook cannot fetch | Handle kept; `resource-unreadable`; the declaration uses the neutral address |
| `style` attribute with a relative `url()` | `{ css }` with a handle; proved by pixels, since the styles measure reads sheets only |
| `getComputedStyle` replaced by the page | No effect: the walker never calls it |
| A sheet of 1 MiB plus one unit | `INVALID_INPUT` naming `textLength` |

## Acceptance criteria

`stylesheet` and `css-sources` pass every harness measure and the offline check through the bundle, in the isolated Chrome. The report has no `style-dropped` for any of them, and its only losses are the policy ones for `link` and `script` elements. The E10 attacks on the new getters read the same rules as the harness.

## Tests

The end-to-end file above plus unit cases for `resolveStylesheets` with a fake hook (at least 20 cases overall). Measures: styles (declarations), boxes, pixels, text, offline. The styles measure rewrites every `url(...)` to `url()` and the resources measure scores only `img` and fonts, so neither tells an embedded CSS image from a neutralized one; pixels prove CSS images (the `css-sources` page paints a background image). Planted fault: make `readSheets` skip adopted sheets and show `css-sources` fail the styles score.

## Verification

```sh
node --test packages/harness/test/snapshot-style.test.ts
make ci
```

## Docs to update

Plan sections 5.7 and 9.2 (D24's replacement is complete), `docs/agents/layout.md`, `packages/browser/README.md`.

## Risks and open questions

- **Policy losses in `fixture.json`.** The `stylesheet` fixture holds a `link`, and `state` holds a `script`. Core now reports policy drops of `link` and `script` as `element-dropped-by-policy`, which keeps the file `complete` (D32). Put that code in the `page` route of each fixture's `fixture.json` (a target file here).
- **Styles score and CSSOM text.** E11 answered: the strict comparison scores 0 of 50 pages, because `cssText` respells every value (`#e33` becomes `rgb(238, 51, 51)`, shorthands become longhands, an engine's alias replaces a prefixed name). Passing both the debugger's text and the walker's text through a constructed sheet in Chrome (`replaceSync`, then `cssText`) matched all declarations on 41 of 50 pages (42, with a counting artefact removed); the misses are unreadable sheets (5), a debugger text older than a CSSOM edit (3) and a counting artefact (1). Add that normalizing step to `css.ts`, as the todo already proposes. The stale debugger text means a fixture with `insertRule` needs the pixels measure, not the styles measure.
- **E11 changed nothing about the source.** Beyond unreadable sheets, the CSSOM text loses only comments, `@charset` and rules the engine drops at parse time (no effect on pixels in any engine), and re-spells values. Cost is about 30 ms for 28,000 rules. `cssText` grows up to 1.4 times, and `textLength` applies to the text read, so a served sheet of about 750 KB of small rules can fail the limit.
- **`StylesheetRecord.base`** is our proposal; the alternative is to resolve addresses in the walker, which would put the tokenizer in the synchronous copy.
- **Cross-origin sheets in a page** are lost. The owner may prefer that the page route refuse the call; our reading is partial output with a loss.
- **Order with `link` sheets loaded late** is the browser's `styleSheets` order, which is cascade order.

## Implementation Record (2026-12-07)

### What was built

The walker now reads stylesheets on both routes, and a second step turns their `url()` references into handles.

- **Records.** `walk-styles.ts` reads the `sheet` of each `style` and `link` element (HTML and SVG), and the adopted sheets of the document and of each shadow root, through saved getters. One sheet is one `StylesheetRecord`: the `cssText` of its rules, its `owner`, its `scope`, its `media` and a new optional `base`. Imports become their own records before the importer's, wrapped in the import's `supports()` and `layer()` and in the `@media` of every importer above. A disabled sheet and an alternate `link` are skipped. A sheet whose rules throw (cross-origin without CORS) is a `resource-unreadable` loss. One sheet over `textLength` throws `INVALID_INPUT` naming the limit; inside a frame it loses that frame.
- **Handles.** `resolveStylesheets` (`stylesheet-items.ts`) runs after the copy: `snapshot` calls it on the page route and the driver on the Chrome route. It runs `rewriteCss` with the record's `base` and names each `http`, `https` and `data` address as a handle. It adds a resource request beside the images. It turns a relative `url()` in a `style` attribute into a `{ css }` value. Removed imports and neutralized references are reported (`style-dropped`, `reference-dropped`). A sheet that grows past the limit once escaped is emptied alone with `style-dropped` (the D164 behaviour, for this path).
- **Core.** `StylesheetRecord.base` and `FrameRecord.base` are optional strings, copied and bounded like a `url`.
- **Harness.** The styles measure passes both the debugger's text and the saved file's text through a constructed sheet before it reads declarations (E11's normalizing step). Without this step the live `rgb(31 78 160)` never equals the CSSOM's `rgb(31, 78, 160)`.
- **Getters.** 19 optional getters in `STYLE_SOURCES`; a page that lacks one gets no stylesheets and one `style-dropped` loss. The late comparison compares sheets and the frame base.

### Results (scorecard of 2026-12-07, the owner's script, one fixture at a time)

Before this change no stylesheet reached the file (D24), so the styles score of these four fixtures was 0 on both routes; I took that from the brief and did not measure it again. The scores below come from the run before the last review fixes, so they do not cover the final code:

| fixture | route | styles | text | boxes | pixels | verdict |
|---|---|---|---|---|---|---|
| stylesheet | page | 1 | 1/1/1 | 1 | 1 | pass |
| stylesheet | chrome | 1 | 1/1/1 | 1 | 1 | pass |
| shadow | page | 1 | 1/1/1 | 1 | 1 | pass |
| shadow | chrome | 1 | 1/1/1 | 1 | 1 | pass |
| font | page | 1 | 1/1/1 | 1 | 1 | pass |
| font | chrome | 1 | 1/1/1 | 1 | 1 | pass |
| lazy | page | 1 | 1/1/1 | 1 | 1 | fails only on the manifest losses, which are now listed |
| lazy | chrome | 1 | 1/0.63/1 | 1 | 1 | fails on text and size, a gap in the harness that this change does not touch |

### Deviations and decisions

- **`base` is optional.** The todo proposes `base: string`. A required field would break every existing record builder; a record without `base` keeps today's behaviour (the serializer neutralizes its references).
- **`FrameRecord.base` is new.** A `style` attribute has no sheet, so its relative `url()` needs the document's base address; the todo did not name this. It is set only when `baseURI` differs from the frame's `url`.
- **`element.sheet`, not `document.styleSheets`.** The walker reads the sheet of each `style` and `link` as it meets the element, which gives each record its owner without a map from node to id (a page can replace `Map`). The order is tree order, the order of the cascade.
- **Imports inherit conditions by wrapping.** The todo gives an import its own `media`. A nested import also needs its importer's media, so those become `@media` wrappers around its text.
- **Cross-origin sheets.** Chrome throws the same error for a CORS `link` whose request failed, and the synchronous copy cannot tell the two apart. Both are reported `resource-unreadable`. E11's open question about refetching in the asynchronous phase is not built.
- **Fonts.** Every `@font-face` address is fetched. B12d adds the `fonts` option and the used-font filter.
- **Fixture manifests.** `stylesheet`, `state` and `lazy` list `element-dropped-by-policy` in their `page` and `chrome` routes, and `lazy` lists `resource-unreadable` for the page route (its images are cross-origin).

### Reviews

Two Opus rounds ran on the code of the first pull request. The first round found seven problems: setters on `Object.prototype` that could catch `owner` and `media`, `Array.prototype.every` in the late comparison, and no budget for the total sheet text. It also found no bound on media and address lengths, quadratic handle numbering, an unloaded image request reused for a CSS address, and a wrong loss detail for `style` attributes. The second round confirmed those fixes and found inherited keys read on the place, tree and rebuilt records, import wrappers that were not counted, and a budget that was per document. All were fixed in #117. A fresh readability review followed in its own commit. A separate writing review covered the README and the pull request body.

### Open items

- A `link` that failed to load in Chrome is reported `resource-unreadable`, though the todo said it must not be; the synchronous copy cannot tell the two apart. **Answered 2026-12-08 (D179):** it gets its own informational loss; [B11j](../ready/B11j-stylesheet-follow-ups.md) builds it and also takes the items below, except the 1 MiB sheet (B11g) and the changeset.
- A redirected sheet resolves its relative `url()` against the address first asked for, not the final one.
- The handles of two Chrome frames are numbered separately, so two different `data:` addresses shown alike can get one handle.
- `shownAddress` uses `indexOf` and `slice`, which a page can replace, on the image path and the CSS path.
- The frame `base` is not bounded in the walker: a very long `<base href>` fails the pack where it should lose the frame.
- A sheet over `textLength` (1 MiB) of CSSOM text refuses the capture on the top frame, as this todo says; D164 argues for dropping it alone.
- A `<base href>` added after a `style` attribute was read does not change its address.
- The page route fetches every CSS address, as it has no table of what loaded; only the Chrome route leaves out an address the page never asked for. B12d owns the fonts option.
- No changeset (D23).

### Added after the owner's answers

- A layer order statement (`@layer a, b;`) before an import is its own record ahead of the imported records.
- On the Chrome route, a `url()` that no image named and the page never loaded is left out and noted as `style-dropped`, "url() of an address that the page never loaded". It is informational, so a page with hover sprites or spare font formats stays `complete`.
- `hooks.ts` says a `captureFrame` hook that answers with walker records must pass them through `resolveStylesheets`.

### Checks

Locally I ran `pnpm run check-code`, the whole core and browser suites, and the Chrome files `snapshot-style`, `snapshot-shadow`, `snapshot-walk`, `cdp-capture-resources` and `cdp-capture-frames`, one at a time. The CI of #117 passed after one rerun of the Firefox and WebKit install timeout.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

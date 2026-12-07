# B11d: Read stylesheets from a live page into records

> Research done: [E11](../done/E11-css-source-in-a-page.md) recommends the CSSOM text, as below. **Decided 2026-12-05 (D37):** the owner accepted the recommendation: each stylesheet is read as CSSOM text, with `url()` resolved against the sheet's address (E11 result 'RB'), and the synchronous copy refetches no served text ([results](../../research/capture-engine/css-source.md), 2026-12-05). The steps are unchanged except the additions under "What E11 found".

| Field | Value |
|---|---|
| ID | `B11d` |
| Status | `ongoing` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.7 and 9.2 (row 11 onward, the styles todo); decisions D22, D24 and D28 |
| Depends on | B10, B11b, B11e, B12b, B13, B14, E11 |
| ADRs | None |
| Branch | `feat/b11d-walker-reads-stylesheets` |
| PR title | `feat(browser): read stylesheets and inline styles from a page into records` |
| Size | L planned (about 400 lines of source, 600 of tests); expect more. Split off the `@import` inlining into B11f if the diff passes 900 lines |
| PR | — |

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
- [ ] Add `base` to `StylesheetRecord`; update tests of core.
- [ ] Write `walk-styles.ts` and the getters; add the call sites.
- [ ] Write `resolveStylesheets` and connect it to the hook of B12b.
- [ ] Make the `stylesheet` fixture pass; then add `css-sources`.
- [ ] Repeat the E10 attack matrix for the new getters (replaced `cssRules`, `cssText`, `styleSheets`).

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

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

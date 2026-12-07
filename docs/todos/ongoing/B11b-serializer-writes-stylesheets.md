# B11b: Write stylesheet records as `style` elements

> **Decided 2026-12-05 (D63, D80).** D63: the owner chose 'Informational (Recommended)', so `style-dropped` stays informational and a page that loses a whole sheet stays `complete`. D80: the owner chose 'Yes, B11b checks it (Recommended)', so this todo checks that a handle's context fits where the rewriter put it (see the steps and tests).

> **Note, 2026-12-05:** a record's text may open with an `@layer` or `@supports` wrapper that the walker writes for an import; the import's media arrives in the record's `media`. Nothing here changes. ([E11 results](../../research/capture-engine/css-source.md); recommended, awaiting owner)

| Field | Value |
|---|---|
| ID | `B11b` |
| Status | `ongoing` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.2, 5.7 and 9.2 (row 11 onward, the styles todo); decisions D24, D27 and D28 |
| Depends on | B11a, B11c, B12a, B9e, B9g |
| ADRs | None |
| Branch | `feat/b11b-serializer-writes-stylesheets` |
| PR title | `feat(core): write stylesheet records as style elements and stop dropping them` |
| Size | L planned (about 400 lines of source, 600 of tests). Not split further because the serializer, the packer and the report change together; if the diff passes 900 lines, move the harness end-to-end test to its own pull request |
| PR | — |

## Goal

Replace the drop of D24 for `style` elements and stylesheet records. `serializeFrame` writes each `StylesheetRecord` as a `<style>` element after `rewriteCss` (B11a) has neutralized what it cannot embed, takes tokens for the resource segments, and the packer releases the file only when the browser verifier (B11c) accepts it. After this todo a hand-built record stream for the `stylesheet` and `font` fixtures packs to a file that scores 1 on the resources, styles, boxes and pixels measures.

## Context

- D24: "from B9 to B10, every `style` element and attribute is dropped and reported as `style-dropped`"; the styles todos replace it. D27: `style-dropped` is informational (file stays `complete`). D28: loosen the scan only with evidence ([B11c](../done/B11c-verifier-checks-css.md) gives it).
- [B9a](../done/B9a-serializer-documents.md): `serializeFrame(..., ignored)` counts stylesheet and state records and notes `style-dropped`; `keptAttributeValue` drops every `style` attribute. [B9b](../done/B9b-serializer-shadow-and-frames.md): frames carry their `ignored` records.
- [B9c](../done/B9c-spooling-packer.md): tokens, the anchor, `RESOURCE_SLOTS`; the anchor accepts a token followed by `"` or its escaped form, so `url("data:...;base64,TOKEN")` with a double quote passes.
- [E8](../../research/capture-engine/skeleton-verification.md): correct CSS forms were inert in all three engines; moved tokens were rejected.
- [B9e](../done/B9e-hostile-cases.md): its eight style rows are `serializer` cases that test absence only. [B9g](../done/B9g-nesting-repair.md): "once row 11 keeps styles, retagging a `p` or an `a` can change which rules match".

## Scope

**In scope:** records of kind `stylesheet` in the document, in a shadow root and in a frame; `media` on the written element; CSS resource slots (image and font types); the loss rules for what stays dropped; the B9e style rows; the end-to-end test from hand-built records.

**Out of scope:** `style` attributes ([B11e](B11e-inline-style-attributes.md)); reading sheets from a page ([B11d](B11d-walker-reads-stylesheets.md)); the `fonts` option and the move of `@font-face` out of shadow trees ([B12d](B12d-fonts.md)); fetching bytes ([B12b](../done/B12b-page-fetch-and-images.md)).

## Target files

| File | Change |
|---|---|
| `packages/core/src/serialize.ts`, `source.ts` | write a `style` element per record; stop counting stylesheet records as ignored |
| `packages/core/src/items.ts`, `stream.ts` | `copyStylesheet` keeps the segments (it keeps none today, for memory); the bounds are the 1 MiB sheet text of D25 and the packer's total text of 2^27; stop passing stylesheet records on as `ignored` |
| `packages/core/src/pack.ts` | `capturedStrings` also yields sheet text, so the token nonce avoids it |
| `packages/harness/src/scan.ts` | only if the offline scan rejects a file with a neutralized reference or a `style` element; the todo says which rule changed |
| `packages/core/src/rules.ts` | `CSS_RESOURCE_SLOTS` (context to allowed media types: images, and fonts `font/woff2`, `font/woff`, `font/ttf`, `font/otf`) |
| `packages/core/src/losses.ts` | document which cases still note `style-dropped` |
| `packages/core/src/repair.ts` | the repair loop sees `style` elements as ordinary elements; add the loss detail named below |
| `packages/core/test/serialize-style.test.ts`, `pack-style.test.ts` | (new) |
| `packages/harness/test/hostile-cases-style.ts`, `hostile-cases*.ts` | the style rows with a `style` element or a sheet (all but the attribute row, which [B11e](B11e-inline-style-attributes.md) owns) and `shadow-root-with-a-stylesheet` change from `serializer`/absent to neutralized, with the layer that stops each |
| `packages/harness/test/style-browser.test.ts` | (new) hand-built records of the `stylesheet` and `font` fixtures, packed, opened, scored |
| `docs/agents/layout.md`, `packages/core/README.md` | say what the serializer now writes |

## What it does (proposals)

- **Where a sheet goes.** A record whose `owner` is a `style` element is written at that element's position, with the record's text instead of the page's children. A record whose `owner` is a `link` the policy drops is written at the link's position, so the cascade order holds. A record with no owner (an adopted sheet) is written last in its scope: as the last child of `body` for scope 0 (adopted sheets cascade after document sheets), or as the last child of a shadow template. A `style` element with no record is dropped with `style-dropped`, as today. Records of one scope keep their stream order, which is the cascade order.
- **Text.** The segments pass `rewriteSegments` (B11a), which joins adjacent strings and reads each run in its context, so a route's leftovers are neutralized and the neutral value is left alone. Each resource segment then becomes `url("data:<type>;base64,<token>")` through `claimResourceAddress`, with the allowed types from `CSS_RESOURCE_SLOTS` for its context. The context travels with the handle: B11a widened `CssSegment` to carry `context: 'image' | 'font'`, and the serializer reads it.
- **Media.** `media` is kept only if it holds letters, digits, spaces, commas, parentheses, colons, dots, slashes and hyphens. Otherwise the whole record is dropped with `style-dropped`, never written without its condition.
- **What still notes `style-dropped`:** a `style` element or sheet in a foreign namespace; a `media` that fails the rule; `NeutralizedPart` entries of kind `import` or `removed` (an `@import`, `@namespace`, `@charset`, a legacy loader). A sheet whose text is empty after rewriting is written as nothing without a loss. A `reference` entry (a neutralized `url()`) adds `reference-dropped` (content; the file is `partial`).
- **Repair (D21).** When `nesting-repaired` retags or splits an element and the frame has a stylesheet, the loss detail adds "style rules may no longer match". No new code; the field is text. B9g's rule that a repair keeps all text stays as is.
- **Counting.** Written sheets count against the node budget and the 1 MiB text limit as text nodes do; the output ceiling counts them.

## Steps

- [ ] Write `CSS_RESOURCE_SLOTS` (the font signatures and types come from [B12a](../done/B12a-media-type-and-hash-in-packer.md)) and a test that every type it allows is on B11c's list, and tests that each context takes only its types (E8: a `video/webm` label was accepted on a poster).
- [ ] Check (D80, from B11a's open item) that each resource segment's `context` fits the place where `rewriteSegments` leaves its reference: a `font` handle only in an `@font-face` `src`, an image handle only where an image is valid. A handle in the wrong place is neutralized, noted as `style-dropped`, and never written as a live `url()`. Add the rows below.
- [ ] Teach `source.ts` to attach stylesheet records to their scope and owner; teach `serialize.ts` to write them; remove them from `ignored`.
- [ ] Change B9e's style rows to the new expectation, each naming the layer that stops it (rewriter, anchor, verifier scan).
- [ ] Write the unit tests, then `style-browser.test.ts`; confirm the offline check passes a file that holds a neutralized reference.
- [ ] Update docs.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| One record, owner a `style` element | One `style` element at that position; the page's own children are not written twice |
| A record whose owner is a dropped `link` | A `style` at the link's position; the link's own policy loss stays |
| Two records in the shadow scope 5 | Two `style` elements last in the template, in order (adopted sheets come after owned ones in the cascade) |
| A record in a child frame | Written inside that frame's `srcdoc`; its token appears in the nested attribute and is replaced once |
| A resource segment of type `image/png` in a `font` context | `media-type-refused`; the reference is neutralized |
| A resource segment whose `context` is `font` but whose reference sits in a `background` declaration, and the reverse (D80) | The reference is neutralized; `style-dropped`; the unit test names the context pair |
| A string segment holding `@import url(x)` | Removed; `style-dropped` |
| A string segment holding `</style><script>` | `\3c` escapes; the tree match passes; no script |
| `media` of `(min-aspect-ratio: 16/9)` and of `x" onload="y` | The first kept; for the second the record is dropped with `style-dropped` |
| A stylesheet of 1 MiB plus one unit in one segment | `INVALID_INPUT` as for other oversize text |
| A page with `p>div` repaired and `p+div{}` in a sheet | `nesting-repaired` detail includes "style rules may no longer match" |
| The `stylesheet` fixture's records | File passes every score; `style-dropped` absent from the report |

## Acceptance criteria

Hand-built records for the `stylesheet` and `font` fixtures (no `link` or `script` element, so no policy loss) pack and verify in Chrome with no request, score 1 on text, resources, styles, boxes and pixels, and the report holds `status: 'complete'`. A neutralized `url()` makes the report `partial`. The loosened scan still rejects every B9e hostile case that is not a clean style.

## Tests

Core: at least 25 cases (rows above, plus every `CSS_RESOURCE_SLOTS` pair) on Node and Bun. Harness: the end-to-end file with the sealed, sinkholed Chrome, the harness measures `compareResources` (styles and resource scores), `compareBoxes`, `comparePixels`, the offline check and the static scan, and one E8-style planted fault: move a token from `url("TOKEN")` to `@import "TOKEN"` in the skeleton and show the file refused.

## Verification

```sh
node --test packages/core/test/serialize-style.test.ts packages/harness/test/style-browser.test.ts
make ci
```

## Docs to update

Plan sections 5.7 and 9.2, the paragraph that says "from B9 to B10 CSS is dropped", D24 (add "replaced by B11b"), `docs/agents/layout.md`, `packages/core/README.md`.

## Risks and open questions

- **Context field.** A wrong context refuses fonts or images; the slot-pair tests guard it. D80 adds the check of a handle's context against its position, which B11a left open.
- **Cascade order with `link` sheets** that the page loaded after inline sheets: the record stream order must be the document order; [B11d](B11d-walker-reads-stylesheets.md) owns that.
- **`style-dropped` stays informational (D27, D63).** Decided 2026-12-05: the owner chose 'Informational (Recommended)'. A page that loses its whole stylesheet to a removed `@import` stays `complete`.
- **Retag and split with CSS** may change appearance. The loss text is only a warning; the harness boxes and pixels measures are the check, and no fixture yet has a repaired page with CSS. Proposal: add one in this todo.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

# B12d: Embed, keep local or omit web fonts, and move `@font-face` out of shadow trees

> **Decided 2026-12-05 (D67, D79).** D67: the owner chose 'Accept (Recommended)', so `fixture.json` gains an optional `options` object (first user: `fonts`), which [B12b](../done/B12b-page-fetch-and-images.md) adds to the harness. D79: the owner chose 'Close in B12d (Recommended)', so this todo closes an open sheet before it appends hoisted fonts. [B11a](../done/B11a-css-reference-rewriter.md) leaves a sheet that ends inside an at-rule or selector prelude (`@media x`) open there, and hoisted text would then become that rule's block.

| Field | Value |
|---|---|
| ID | `B12d` |
| Status | `ongoing` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.3, 5.7, 7.2 and 9.2 (row 11 onward, resources); decisions D12, D16 and D27 |
| Depends on | B11d, B12a |
| ADRs | None |
| Branch | `feat/b12d` |
| PR title | `feat(core): embed fonts by option and hoist font-face rules out of shadow trees` |
| Size | M planned (about 300 lines of source, 450 of tests); expect L |
| PR | — |

## Goal

Make the `fonts` option real and keep text in its web font offline. With `fonts: 'embed'` (default) each font a page used travels as a resource and the `font` fixture renders in its font; `'local'` keeps `local()` sources only; `'omit'` writes no `@font-face`. Every `@font-face` leaves shadow roots for the document of its frame, because a font declared only in a shadow root fails in all three engines (E1).

## Context

- Plan section 5.3: `fonts?: 'embed' | 'local' | 'omit'`, default `embed`; D12: fonts embedded in personal copies. Section 5.7: "Move every `@font-face` out of shadow trees".
- [E1](../../research/capture-engine/offline-output.md): `data:` fonts pass in Chromium, Firefox and WebKit; shadow-only `@font-face` fails in all three; a document-level one is used inside a shadow root.
- [B9b](../done/B9b-serializer-shadow-and-frames.md): "Moving `@font-face` out of shadow trees belongs to the style work of row 11".
- [B5e](../done/B5e-resources.md): the resources measure weighs a font by the area of text that names its family; a font nothing names weighs 0. Fonts made with `new FontFace` have no rule and are not scored.
- [E4](../../research/capture-engine/large-page-memory.md): 50 fonts in CSS are expensive; fonts are also the largest resources on many pages.
- [E3](../../research/capture-engine/byte-retrieval.md): fonts were the resources a page fetch could not always read, but a font load needs CORS, so an in-page fetch of a font that loaded works.
- `fixtures/font`: `boxes.ttf` on origin B in a `style` element.

## Scope

**In scope:** the `fonts` option in `snapshot` and in the serializer; the hoist; picking only fonts the page used; a loss code `font-omitted`; fixtures for each mode.

**Out of scope:** `unicode-range` subsetting of our own; `FontFace` objects made by script; variable font axes beyond keeping the descriptors; icon fonts' text (they are text); fonts in SVG ([B18](B18-svg-and-mathml.md)).

## Target files

| File | Change |
|---|---|
| `packages/core/src/pack.ts` | `PackOptions.fonts`, passed to the serializer (`pack` reads only `limits` and `signal` from the options today) |
| `packages/browser/src/getters.ts` | save `performance.getEntriesByType` |
| `packages/harness/src/manifest.ts`, fixtures | `fixture.json` gains an optional `options` object (first user: `fonts`), read by the end-to-end tests |
| `packages/core/src/report.ts`, `losses.ts` | add `'font-omitted'` to `LOSS_CODES`; `LOSS_DROPS_CONTENT['font-omitted'] = false` (an option, D27) |
| `packages/core/src/serialize.ts`, `css.ts` | move the `@font-face` blocks of a shadow-scope record to the frame's document scope; apply `fonts` |
| `packages/core/src/options.ts` | none; the option exists |
| `packages/browser/src/walk-styles.ts`, `snapshot.ts` | pass `fonts`; fetch only used fonts |
| `packages/browser/src/snapshot.ts` (`unsupportedInPage`) | accept `fonts` (already accepted) |
| `packages/harness/fixtures/font-shadow/`, `font-modes/` | (new) a shadow-only font; a page for `local` and `omit` |
| `packages/harness/test/snapshot-font.test.ts` | (new) |
| `docs/agents/layout.md`, `packages/core/README.md` | document |

## What it does (proposals)

- **`embed`.** Each `url()` in an `@font-face` `src` is a `font` reference ([B11a](../done/B11a-css-reference-rewriter.md)). In the page, `handleFor` returns `'omit'` for an address that is not among `performance.getEntriesByType('resource')` (the page never loaded it), so an unused subset costs nothing and loses nothing. If the buffer holds 250 entries or the page raised the buffer-full event, every font `url()` is requested instead, so no used font is missed. The Chrome route's host decides its own.
- **`local`.** Remove each `url()` and its `format()`; keep `local()`. A rule with no source left is removed. Each rule changed or removed notes `font-omitted` with detail `local`.
- **`omit`.** Remove every `@font-face` rule, noting `font-omitted` with detail `omit`. Text falls back to the families that the page named next.
- **Hoist.** For a record whose scope is a shadow root, the serializer lifts each top-level `@font-face` block out of its text. It appends the blocks to the first document-scope sheet of the same frame, or to a new `style` at the start of `head` when there is none. A clash (one family and descriptors, different `src`) keeps both in document order, so the first declared wins. No loss is noted, because nothing is lost; it is a risk below.
- **Informational.** `font-omitted` follows the option, so the file stays `complete` (D27). A font the page used but the route could not fetch is `resource-unreadable` (content).

## Steps

- [ ] Test what [B12a](../done/B12a-media-type-and-hash-in-packer.md) gives: a font labelled `application/octet-stream` embeds; an HTML file labelled `font/woff2` is refused.
- [ ] Research first, small: does Resource Timing list fonts that CSS loaded, across origins, in Chrome, Firefox and WebKit? Record the answer in the PR. If it is not reliable, embed every font `url()` and let the packer discard the unused ones (D26).
- [ ] Add the loss code, its row in `LOSS_DROPS_CONTENT` and the typecheck follows.
- [ ] Write the hoist on tokens (not text search), with `@media` and `@supports` wrappers handled (an `@font-face` inside `@media` is hoisted with its wrapper).
- [ ] Close the sheet before the hoist (D79): when the sheet text ends inside an open at-rule prelude, selector prelude, block or string, write the closing tokens (`{}`, `}` or the quote) first, then append the hoisted `@font-face` rules. Test it with each kind of open end.
- [ ] Add `fonts` handling to the walker's sheet step and the used-font filter.
- [ ] Write the fixtures and the test; run the three modes.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `font` fixture, `embed` | `boxes.ttf` embedded; resources score 1; boxes and pixels 1; no loss |
| `@font-face` only in a shadow root | Hoisted; the shadow text renders in the font in Chromium, Firefox and WebKit |
| `fonts: 'local'` with `src: local(Foo), url(f.woff2)` | `src: local(Foo)`; `font-omitted` |
| `fonts: 'local'` with only `url()` | Rule removed; `font-omitted` |
| `fonts: 'omit'` | No `@font-face`; no font resource requested; `font-omitted` |
| 50 `unicode-range` subset rules, 3 used | Only the 3 fetched (when the timing buffer is intact) |
| A font the page used that fails to fetch | `resource-unreadable`; `partial` |
| TTF labelled `text/html` | Embedded by its bytes |
| `@font-face` inside `@media` inside a shadow root | Hoisted with its wrapper |
| A sheet that ends in `@media x` or `a {` before the hoisted font is appended (D79) | The sheet is closed first; the hoisted `@font-face` is a rule of its own, and the page's rules keep their meaning |
| Two shadow roots declaring one family differently | Both hoisted in order; no loss; the first wins |
| `new FontFace(...)` made by script | Not captured; the page's text uses a fallback; recorded as a limit (no code) |

## Acceptance criteria

`font` and `font-shadow` pass resources, boxes, pixels and the offline check in Chrome, and in Firefox and WebKit (B6 runs). `local` and `omit` produce files with no font bytes and a `complete` report. `make ci` passes.

## Tests

Core cases (at least 20), harness end-to-end for three modes. Measures: resources (fonts by hash, area weighted), boxes (a font of boxes changes widths, so a missing font fails), pixels, size. Planted fault: skip the hoist and show the shadow fixture fail boxes in all three engines.

## Verification

```sh
node --test packages/harness/test/snapshot-font.test.ts
make ci
```

## Docs to update

Plan sections 5.3 and 5.7 and 9.2; `docs/agents/layout.md`; the CLI text of plan 5.5 is unchanged.

## Risks and open questions

- **Used-font filter** relies on the Resource Timing buffer; the first step finds out whether it holds.
- **Which code for `local` and `omit`.** One new code covers both. The owner may want two.
- **Licensing:** D12 allows fonts in personal copies. Hosted copies and a public directory are deferred (D7).
- **Hoist clashes** across roots can restyle other roots; rare, unmeasured.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Progress (2026-12-08)

D169 splits this todo in two pull requests. The first holds the engine: the `fonts` option, the hoist, the used-font filter and their unit tests in core, browser and cdp. The second holds the fixtures `font-shadow` and `font-modes` and the Chrome end-to-end tests, and then moves this todo to `done/` with its Implementation Record.

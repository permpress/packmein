# B12d: Embed, keep local or omit web fonts, and move `@font-face` out of shadow trees

> **Follow-up 2026-12-08 (D181 to D183):** the owner changed the hoist placement, dropped the hoist of never-loaded fonts and asked for a loss when the timeline is untrusted. [B12i](B12i-font-hoist-follow-ups.md) builds them; questions 4 to 6 of the Open section stay open.
>
> **Decided 2026-12-05 (D67, D79).** D67: the owner chose 'Accept (Recommended)', so `fixture.json` gains an optional `options` object (first user: `fonts`), which [B12b](../done/B12b-page-fetch-and-images.md) adds to the harness. D79: the owner chose 'Close in B12d (Recommended)', so this todo closes an open sheet before it appends hoisted fonts. [B11a](../done/B11a-css-reference-rewriter.md) leaves a sheet that ends inside an at-rule or selector prelude (`@media x`) open there, and hoisted text would then become that rule's block.

| Field | Value |
|---|---|
| ID | `B12d` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.3, 5.7, 7.2 and 9.2 (row 11 onward, resources); decisions D12, D16 and D27 |
| Depends on | B11d, B12a |
| ADRs | None |
| Branch | `feat/b12d` |
| PR title | `feat(core): embed fonts by option and hoist font-face rules out of shadow trees` |
| Size | M planned (about 300 lines of source, 450 of tests); expect L |
| PR | #127 (engine), second PR (fixtures and Chrome tests) |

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

- [x] Test what [B12a](../done/B12a-media-type-and-hash-in-packer.md) gives: a font labelled `application/octet-stream` embeds; an HTML file labelled `font/woff2` is refused.
- [x] Research first, small: does Resource Timing list fonts that CSS loaded, across origins, in Chrome, Firefox and WebKit? Record the answer in the PR. If it is not reliable, embed every font `url()` and let the packer discard the unused ones (D26).
- [x] Add the loss code, its row in `LOSS_DROPS_CONTENT` and the typecheck follows.
- [x] Write the hoist on tokens (not text search), with `@media` and `@supports` wrappers handled (an `@font-face` inside `@media` is hoisted with its wrapper).
- [x] Close the sheet before the hoist (D79): when the sheet text ends inside an open at-rule prelude, selector prelude, block or string, write the closing tokens (`{}`, `}` or the quote) first, then append the hoisted `@font-face` rules. Test it with each kind of open end.
- [x] Add `fonts` handling to the walker's sheet step and the used-font filter.
- [x] Write the fixtures and the test; run the three modes.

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

## Implementation Record (2026-12-08)

The `fonts` option works on both routes, and `@font-face` rules leave shadow roots. D169 split the work: the engine and its unit tests are #127, the fixtures and Chrome tests are this change's pull request.

### What was built

- **Option.** `pack` reads `options.fonts` (`embed` default, `local`, `omit`) once and refuses any other value with `INVALID_INPUT`. `snapshot` checks it first and passes the value it read to `pack`. `captureTopFrame` and `packTopFrame` take `fonts`.
- **Loss code.** `font-omitted`, informational (`LOSS_DROPS_CONTENT` is `false`), so a file stays `complete` (D27). Detail `local` counts removed sources and rules, `omit` counts removed rules.
- **Used-font filter.** On the page route `font-timing.ts` answers from Resource Timing for the top frame; with no trustworthy timeline every font is fetched. The Chrome route leaves out a font Chrome never requested. Both now drop it silently from its `src` (the rewriter's `'omit'` answer). An unused rule keeps its other sources.
- **`local` and `omit`.** The route hands the packer a handle that names no request, so nothing is fetched. The packer removes it: `local` takes out each font `url()` with its `format()`, and a rule left with no `src`; `omit` takes out every `@font-face`, `@layer` blocks included.
- **Hoist.** `splitFontFaces` (`font-faces.ts`) works on the tokens. It takes `@font-face` rules out of shadow-root sheets with their `@media`, `@supports` and `@container` wrappers and appends them to the first document sheet that has no `media`, or to a `style` after the head scaffold. An identical rule is written once. A sheet that ends in an open prelude is ended first (D79).
- **Tests.** 30 serializer cases, three `pack` cases, four browser cases for the timeline, nine for stylesheet items, and in Chrome the fixtures `font-shadow` and `font-modes` (page route: `snapshot-font.test.ts`; Chrome route: `cdp-capture-fonts.test.ts`).

### Scorecard (the owner's script, one fixture at a time)

| Fixture | Route | Before | After |
|---|---|---|---|
| `font` | page | complete, no loss, every score 1, 1,709 bytes | the same |
| `font` | chrome | complete, no loss, every score 1, 1,709 bytes | the same |
| `font-shadow` | page and chrome | not run (new fixture) | complete, no loss, every score 1, 1,858 bytes |

`font` scored 1 before, because the fonts were always fetched (B11d). The change leaves it there. The new fixtures prove the filter and the modes: with six `unicode-range` subsets of which the text uses three, `embed` embeds three and the server sees no request from the capture for the other three, and `local` and `omit` write no font bytes and make no request of their own.

### Findings that the todo did not expect

- **A font that only a shadow root declares is never loaded by the live page** (E1: the engines ignore it). The page route's filter therefore leaves it out, and the saved file looks like the live page. The hand-written file with the font hoisted scores 0.39 on boxes against the live page. So the todo's planted fault (skip the hoist and the shadow fixture fails boxes) does not hold; no fixture can show that. The `font-shadow` fixture declares the font in the document and again in the shadow root, so that the hoist runs and the duplicate rule is written once.
- **Later `@font-face` rules win a clash** in CSS Fonts, not the first, so the todo's "the first wins" is wrong for rules written after the document's own. The hoisted rules go after the carrier sheet's rules and win over a document rule of the same family and descriptors. The live page ignored the shadow rule, so this can restyle the document's text (see the questions).

### Deviations

- An unfinished at-rule at the end of a sheet is ended with `;`, not `{}` (a selector still gets `{}`), so that `@layer a` and similar statements stay valid.
- The `style` that carries hoisted rules when no sheet can goes after the head's policy metas, not at the start of `head`.
- A rule from a sheet with `media` is wrapped in the same `@media`; a document sheet with `media` never carries hoisted rules; a `media` with unbalanced parentheses hoists nothing.
- `@layer` blocks are not hoisted (it would reorder the document's layers). A `@font-face` inside `@layer` in a shadow root stays there, with no loss.
- Under `local` or `omit` the route lists no request for a font, and the packer removes the handle; the todo put the filter in the route only.
- `serialize.ts` hit its size limit after B15a's merge, so the token prefix and counter moved to `serialize-tokens.ts`, and `copiedSheets` to `sheets.ts`.

### Reviews

- Opus, round 1, on the engine: a `fonts: 'local'` rule at an odd position deleted the rules before it; `omit` left handles in nested rules (a lost resource); a hoisted `@layer` reordered layers; the carrier check matched text inside `@media`; an unbalanced `media` swallowed later rules; a top-level `;` ended a selector too early; `fonts` was read twice. All fixed.
- Opus, round 2, independent: `omit` kept rules inside `@layer`; `local` removed a rule that still had a source in a second `src`; a font handle in a function stayed under `local`; a font still loading was judged unused; `@import` was closed with `{}`; the options spread read getters again. All fixed.
- Readability: a fresh subagent given the diff and the skill; its fixes are in their own commit.
- Prose: drafted with the writing skill; reviewed by myself with `writing-review` (a self-review, not independent).

### Open

Questions 1 to 3 were answered on 2026-12-08 (D181 to D183, relayed; the option labels were not recorded). B12i built the changes. Questions 4 to 6 are OPEN owner questions; nobody has decided them.

1. **Hoist placement.** ANSWERED (D181), BUILT in B12i: hoisted rules go in a `style` before every document sheet, so a document rule wins. D79's closing step goes with it.
2. **A font only a shadow root declares.** ANSWERED (D182), BUILT in B12i: the live page never loads it, so the filter drops it and the plan no longer hoists never-loaded fonts.
3. **Resource Timing cannot be trusted** (a page calls `performance.clearResourceTimings()` or shrinks the buffer below 250, the buffer is empty, or `document.fonts` has not loaded). ANSWERED (D183), BUILT in B12i: keep the fetch-everything fallback and note an informational loss that says the timeline was untrusted. The name `font-timeline-untrusted` is our proposal. Fonts of text that was never drawn (a closed `details`, a hover menu) are still left out; that is not part of the answer.
4. **OPEN: a `@font-face` inside `@layer` in a shadow root.** It stays where it is with no loss, so the saved file may lose the font (the document never sees it) or, if the layer name also exists in the document, embed it twice. Should it be a loss, or hoisted whole?
5. **OPEN: one code for `local` and `omit`.** `font-omitted` covers both, told apart by its detail. Should they be two codes?
6. **OPEN: Firefox and WebKit Resource Timing.** The capture runs in Chrome only, so nobody checked that the timeline behaves the same in the other two engines. The `font-shadow` fixture opens offline in all three engines in CI.

Smaller items, not owner questions: text appended to a sheet is charged to the total length budget, not to the per-sheet text limit; a font declared in a shadow root and in a sheet with `media` is written twice; no changeset (D23).

### Checks

`pnpm run check-code`; the whole core, browser, cdp and node suites; `snapshot-style`, `cdp-capture-resources`, `cdp-capture-fonts` and three of the four `snapshot-font` tests locally (the fourth opens Firefox and WebKit, which this machine lacks). GitHub's sharded run is the gate.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

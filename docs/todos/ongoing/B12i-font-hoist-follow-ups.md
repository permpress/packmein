# B12i: Hoist fonts before every document sheet, drop never-loaded fonts, and note an untrusted timeline

> **Decided 2026-12-08 (D181, D182, D183).** The owner answered three questions of the [B12d record](../done/B12d-fonts.md): hoisted rules go in a `style` before every document sheet (D181), a font that only a shadow root declares is dropped, not hoisted (D182), and a page whose Resource Timing cannot be trusted gets an informational loss (D183). The option labels were not recorded. The owner has not confirmed the loss code name `font-timeline-untrusted`, which is our proposal. Questions 4 to 6 of the B12d record stay open; this todo does not decide them.

| Field | Value |
|---|---|
| ID | `B12i` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.7 and 9.2 (Fonts, follow-up); decisions D79, D181, D182, D183 |
| Depends on | B12d |
| ADRs | None |
| Branch | `fix/b12i-font-hoist` |
| PR title | `fix(core): hoist shadow fonts before document sheets and note an untrusted font timeline` |
| Size | M (200-400 changed lines) |
| PR | — |

## Goal

Make three changes to the font work of B12d. (1) Write the hoisted `@font-face` rules into one `style` placed before every document sheet of their frame, so a document rule with the same family and descriptors wins, and stop closing an open sheet, since nothing is appended to one. (2) Do not hoist fonts that only a shadow root declares. The used-font filter drops them, so the saved file matches the live page, where those fonts never load. (3) When the filter cannot trust Resource Timing, keep fetching every font and note an informational loss, so the file stays `complete`.

## Context

- [B12d record](../done/B12d-fonts.md), "Findings" and "Open": the first build appended hoisted rules after the document's own, and a later `@font-face` wins a clash in CSS Fonts. The live page ignored a shadow-only rule, so the saved file could restyle document text.
- D79: B12d closed an open sheet before appending to it. B11a's finding stays true (a sheet can end inside an at-rule prelude), but a hoisted `style` is its own element, so the closing step has no work left. `writeHoistedFonts` in `packages/core/src/serialize.ts` is where it runs today, and `splitFontFaces(...).closing` in `font-faces.ts` produces the text.
- E1 (`docs/research/capture-engine/offline-output.md`): a font declared only in a shadow root fails in all three engines, so the live page never loads it.
- `fontsLoadedBy` (`packages/browser/src/font-timing.ts`) answers `undefined` when it cannot trust the timeline (five reasons: a function the page took away, a font set that is not `loaded`, no entries, 250 or more entries, a read that throws). `undefined` means every font is fetched. Today that case leaves no trace in the report.
- Loss codes: `LOSS_CODES` and `LOSS_DROPS_CONTENT` are in `packages/core/src/report.ts` and `losses.ts`. `packages/core/test/pack.test.ts` compares the informational codes with a literal list.

## Scope

**In scope:** the new placement and the removed closing step; the removed hoist fixture expectations; the new loss code and where it is noted; tests; docs.

**Out of scope:** B12d questions 4 to 6, which are open owner questions: a `@font-face` inside `@layer` in a shadow root (lost or embedded twice), one code or two for `local` and `omit`, and Resource Timing in Firefox and WebKit. Fonts of text that was never drawn. A font declared in a shadow root and in a sheet with `media` being written twice. A changeset (D23).

## Target files

| File | Change |
|---|---|
| `packages/core/src/serialize.ts` | `writeHoistedFonts` always writes one `style` before the first document sheet of the frame (directly after the head scaffold if there is no sheet); drop the `carrier` and the `closing` call |
| `packages/core/src/font-faces.ts` | remove `closing` from `FontFaceSplit`, and the carrier state of `FontHoist`, if nothing else reads them; check first with `grep` |
| `packages/core/src/report.ts`, `packages/core/src/losses.ts` | add `font-timeline-untrusted` (proposed name), `false` in `LOSS_DROPS_CONTENT` |
| `packages/core/test/pack.test.ts` | add the code to the informational list; one row: a report whose only loss is it is `complete` |
| `packages/core/test/serialize-font.test.ts` | placement rows below; delete the rows for the closing step |
| `packages/browser/src/font-timing.ts`, `snapshot.ts` | say why the timeline was not trusted, and note the loss once per capture when the filter falls back to fetching everything |
| `packages/harness/fixtures/font-shadow/` | see Steps |
| `packages/harness/test/snapshot-font.test.ts`, `cdp-capture-fonts.test.ts` | drop the expectations that a hoisted never-loaded font renders; add the loss rows |
| `packages/core/README.md`, `packages/browser/README.md` | the placement and the new loss |

## Steps

- [ ] Check the dependency: `ls docs/todos/done/B12d-*.md`.
- [ ] Find every reader of `carrier` and `closing` with `grep -rn "carrier\|closing" packages/core/src`. Remove what only the old placement used.
- [ ] Write the hoisted rules as one `style` that goes before the first document sheet of the frame, wrapped as before (`@media`, `@supports`, `@container`); identical rules are still written once. Comment the reason: a later rule wins, and the live page did not apply the shadow rule.
- [ ] Decide what `font-shadow` shows now. The fixture declares the font in the document and again in the shadow root so that the hoist runs. Keep that, and add a case in which the document and the shadow root declare the same family and descriptors with different `src`, and the text uses it; the saved file must keep the document's font.
- [ ] Remove the expectation that a font declared only in a shadow root is hoisted and used. In the B12d record, the hand-written file that hoisted such a font scored 0.39 on boxes against the live page, so the saved file must not render it.
- [ ] Add the loss code and the `pack.test.ts` entries. Make `fontsLoadedBy` say which of the five reasons applies when it answers `undefined` (choose the return shape; keep the existing call sites working), and note `font-timeline-untrusted` once per capture, with the reason as the detail. The detail holds no page addresses.
- [ ] Write a test that shows whether the Chrome route can reach the fetch-everything fallback. That route leaves out a font Chrome never requested, so it may never read a timeline. If it cannot, drop the Chrome case from Tests and say so in the record; the loss then applies to the page route and to any in-page walker call that falls back.
- [ ] Update the READMEs.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A shadow root and a document sheet declare one family and descriptors with different `src` | The `style` of hoisted rules comes first; the document's rule wins |
| Shadow `@font-face` and no document sheet | A `style` directly after the head scaffold |
| A document sheet that ends inside an at-rule prelude (`@media x`) | Left as copied and no longer touched; the hoisted `style` is a separate element and is not swallowed |
| Hoisted rule inside `@media` or `@supports` in the shadow sheet | Keeps its wrapper |
| Two shadow roots with an identical rule | Written once |
| A font that only a shadow root declares, the live page never loaded it | Not embedded; no request; no loss; the saved file matches the live page |
| `performance.clearResourceTimings()` was called | Every font is fetched; `font-timeline-untrusted`; the file stays `complete` |
| Buffer holds 250 entries or more | The same |
| No resource entries at all | The same |
| `document.fonts.status` is `loading` | The same |
| A read of the timeline throws | The same |
| A trustworthy timeline | No `font-timeline-untrusted` |
| `fonts: 'local'` or `'omit'` | No timeline is read and no `font-timeline-untrusted` |

## Acceptance criteria

The `font-shadow` fixture and the new clash case score 1 on every measure on the page and Chrome routes and open offline in all three engines. A page that clears its timeline saves every font and reports `complete` with the informational loss. `make ci` passes.

## Tests

Core: the placement rows and the removed closing rows; `pack.test.ts` list and one `complete` row. Browser: one case per reason for an untrusted timeline (five), and one for a trusted one. Chrome: the clash case in `snapshot-font.test.ts`, and a page that clears its timeline in `cdp-capture-fonts.test.ts` if that route can reach the fallback. Planted fault: put the hoisted `style` after the sheets again and show the clash case fail.

## Verification

```sh
pnpm --filter @packmein/core exec node --test test/serialize-font.test.ts test/pack.test.ts
pnpm --filter @packmein/browser exec node --test
pnpm --filter @packmein/harness exec node --test test/snapshot-font.test.ts test/cdp-capture-fonts.test.ts
make check
make test
```

## Docs to update

The plan's section 5.7 line on the hoist and the loss-code list, if it names the informational codes; `packages/core/README.md`; `packages/browser/README.md`; the B12d record's Open section (mark questions 1 to 3 as built).

## Risks and open questions

- The name `font-timeline-untrusted` is ours. The owner may pick another.
- The loss does not mean the file lost anything; it tells the report's reader that every font was fetched, which costs time and bytes. It is informational for that reason (D183), and it adds a line to the report of every page that clears its timeline.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

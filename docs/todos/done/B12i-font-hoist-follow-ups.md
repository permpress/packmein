# B12i: Hoist fonts before every document sheet, drop never-loaded fonts, and note an untrusted timeline

> **Decided 2026-12-08 (D181, D182, D183).** The owner answered three questions of the [B12d record](B12d-fonts.md): hoisted rules go in a `style` before every document sheet (D181), a font that only a shadow root declares is dropped, not hoisted (D182), and a page whose Resource Timing cannot be trusted gets an informational loss (D183). The option labels were not recorded. The owner has not confirmed the loss code name `font-timeline-untrusted`, which is our proposal. Questions 4 to 6 of the B12d record stay open; this todo does not decide them.

| Field | Value |
|---|---|
| ID | `B12i` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.7 and 9.2 (Fonts, follow-up); decisions D79, D181, D182, D183 |
| Depends on | B12d |
| ADRs | None |
| Branch | `fix/b12i-font-hoist` |
| PR title | `fix(core): hoist shadow fonts before document sheets and note an untrusted font timeline` |
| Size | M (200-400 changed lines) |
| PR | #132 |

## Goal

Make three changes to the font work of B12d. (1) Write the hoisted `@font-face` rules into one `style` placed before every document sheet of their frame, so a document rule with the same family and descriptors wins, and stop closing an open sheet, since nothing is appended to one. (2) Do not hoist fonts that only a shadow root declares. The used-font filter drops them, so the saved file matches the live page, where those fonts never load. (3) When the filter cannot trust Resource Timing, keep fetching every font and note an informational loss, so the file stays `complete`.

## Context

- [B12d record](B12d-fonts.md), "Findings" and "Open": the first build appended hoisted rules after the document's own, and a later `@font-face` wins a clash in CSS Fonts. The live page ignored a shadow-only rule, so the saved file could restyle document text.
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

## Implementation Record (2026-12-08)

### What was built

- **Placement (D181).** `writeHoistedFonts` (`serialize.ts`) writes the hoisted rules as one `style` placed before the first document sheet of the frame, whatever its `media`, or after the head scaffold when the frame has no document sheet. `placeOfHoistedStyle` picks the place. The carrier sheet and the `closing` step are gone from `serialize.ts` and `font-faces.ts` (`FontFaceSplit.closing`, `FontHoist.carrier`). A rule that a document sheet with no `media` already holds is still not written twice, and the check runs only when a rule was hoisted.
- **Never-loaded fonts (D182).** The used-font filter already dropped a font that only a shadow root declares when the timeline can be trusted. This change removed nothing in the code; the tests and fixture text now say so. A hoisted rule whose sources were all left out is not written (it would sit before the document's own rule of that family for nothing).
- **Untrusted timeline (D183).** `fontsLoadedBy` answers `{ kind: 'trusted', wasLoaded }` or `{ kind: 'untrusted', doubt }` with the doubt `function-missing`, `fonts-loading`, `no-entries`, `buffer-full` or `read-failed`. `resolveStylesheets` notes `font-timeline-untrusted`, informational, once, with the doubt as its detail (no addresses), when the fallback decides a top-frame font that is neither a `data:` address nor named by an image request. `fontsLoadedBy` also distrusts a timeline that holds no entry that CSS started (`no-css-entries`), which is what a page that clears its timeline and then loads a favicon leaves; found when the `font-clash` page route did not fall back. `snapshot` reads no timeline under `fonts: 'local'` or `'omit'`. The code is in `LOSS_CODES`, `LOSS_DROPS_CONTENT` (`false`) and the informational list of `pack.test.ts`, whose loop already tests a `complete` report with that loss alone.
- **Fixture.** `font-clash`: the document declares the family with `font/boxes.ttf`, a shadow root declares it with `font-clash/swapped.ttf` (the same letters in another order, drawn by `assets.ts`), and the page clears its resource timing after the font loads. Page route: both fonts embedded, `font-timeline-untrusted`, `complete`, the document's font wins. The page also carries a script, so `element-dropped-by-policy` is expected on both live routes. Chrome and static routes: the document's font only, no `font-timeline-untrusted`. The page-route test checks the report, the order of the two rules and the offline opening in Chromium, not the resources score: the fallback embeds a font that the live page never loaded, and the measure counts it against the file (so the page route cannot score 1 there; this is open question 3).

### The Chrome route cannot reach the fallback

The Chrome route decides with `wasRequested`, a table of what Chrome asked for, not with Resource Timing. A page that clears its timeline changes nothing there, and the route never notes `font-timeline-untrusted`. `cdp-capture-fonts.test.ts` shows it on `font-clash`: no loss, one font, one `@font-face`. So the loss applies to the page route.

### Scorecard (the owner's script)

The machine's load average stayed between 110 and 340 while three agents ran, so the scorecard was cut down as the coordinator asked. Measured before the change (base worktree at origin/main): `font` on both routes and `font-shadow` on the page route, all scores 1, `complete`, no loss, 1,709 and 1,858 bytes. NOT run: `font-shadow` on the Chrome route before, every route of `font-modes` before, and every "after" run, including `font-clash`. The expectation for `font-clash` after the change is in its manifest (page route: both fonts, `font-timeline-untrusted`, `complete`). GitHub's `snapshot-font` and `cdp-capture-fonts` runs are the evidence for these.

### Deviations

- The todo's "one row in `pack.test.ts`" is the existing loop over the informational codes, so no new row was needed.
- The loss is noted when the fallback decides a font, not on every untrusted timeline. A page with no font, and a simple page with no resources at all (`no-entries`), would otherwise carry a line that means nothing.
- The new loss is noted for the top frame only, because the fonts of another frame are always fetched.

### Reviews

- Opus, round 1: the loss was noted for fonts of other frames; every pack re-split every document sheet; a missing sheet in its parent put the style in the wrong place; the `font-clash` page could race the capture; three closing tests were dropped without need. All fixed. It also found that a page that shrinks the buffer, or clears it and then loads more, still has a non-empty timeline that is trusted (see Open).
- Opus, round 2, independent: a hoisted rule with no `src` was written (the Chrome test would have counted two rules); `in` checks on the timeline object could reach `Object.prototype` in a hostile page, so the shapes now carry a `kind` field; the doc about when the loss is noted was too broad. All fixed.
- Readability: a fresh subagent given the diff and the skill. Its fixes (a helper that notes the loss instead of a side effect inside `isUnusedFont`, `placeOfHoistedStyle`, one default for `fonts`, comments) are in their own commit.
- Planted fault: placing the hoisted `style` after the first sheet fails the placement rows and the clash row of `serialize-font.test.ts`.
- Prose: drafted with the writing skill; reviewed by myself with `writing-review` (a self-review, not independent).

### Open (owner questions, not decided)

1. **The name `font-timeline-untrusted`** is our proposal; the owner has not confirmed it.
2. **When to note it.** Built: once, when the fallback decides a top-frame font. The alternative is every capture with an untrusted timeline, which adds a line to each page with no subresources.
3. **Fonts that only a shadow root declares, under the fallback.** With an untrusted timeline the page route cannot know that the live page never loaded such a font. It fetches and hoists it, so a rule with another family or other descriptors can restyle text while the file stays `complete`. Should the fallback skip fonts that only shadow-scope sheets name?
4. **Shrunk or refilled buffers.** `setResourceTimingBufferSize` below 250, or a clear followed by more loads, leaves a trusted-looking timeline from which a font can be missing. Catching it needs wrappers installed before page code runs (a bigger change). Should it be built?
5. B12d questions 4 to 6 are still open; this todo did not touch them.

### Checks

`pnpm run check-code`; the whole core, browser, cdp and node suites; the Chrome tests I touched (`cdp-capture-fonts` whole, `snapshot-font` for the clash and font-modes cases) were run locally, one at a time, at a load of 100 to 150. `snapshot-font`, `cdp-capture-fonts`, the server and fixture tests run in CI only. Tests that need Firefox or WebKit (`snapshot-font.test.ts` through `checkSavedFixture`, which opens the saved file in all three engines) run only in CI, because those engines are not installed on this Mac. GitHub's sharded run is the gate. No changeset (D23).

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

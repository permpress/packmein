# E11: Find out where the walker should read a page's CSS from

> Research first. [B11d](B11d-walker-reads-stylesheets.md) cannot be finalised until this result is recorded.

| Field | Value |
|---|---|
| ID | `E11` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.7 and 9.2 (row 11 onward) |
| Depends on | None |
| ADRs | None |
| Branch | `docs/e11-css-source-in-a-page` |
| PR title | `docs(research): record E11 CSS source in a page results` |
| Size | M (a results page of about 150 lines; spike code stays on its branch) |
| PR | — |

## Goal

Answer one question: which source gives the most faithful CSS text for a page, as the walker will see it? The candidates are the text of each style sheet as served, the text of the CSSOM rules (`cssRules`, `cssText`), and the research README's proposal: keep the served text while it still matches the live rules, and serialize the CSSOM otherwise (computed styles are a fourth candidate where the CSSOM cannot say). Also record what a route must add to the winner.

## Context

- Plan section 5.7: every `@font-face` leaves shadow trees; `@import` and `url()` need handles. Section 5.1: the walker copies live state in one synchronous step. [B10](B10-page-walker-and-bundle.md) records `style` elements as written and leaves sheets to row 11.
- [E1](../../research/capture-engine/offline-output.md): shadow-only `@font-face` fails in three engines; `data:` `@import` passes. Adopted stylesheets were not tested.
- [E2](../../research/capture-engine/hostile-round-trip.md) and [E8](../../research/capture-engine/skeleton-verification.md): CSS must be rewritten by token, because pattern replacement let requests through, and tokens in CSS need their own end-character rules.
- [B5e](../done/B5e-resources.md): the harness reads a page's declarations through Chrome's `CSS` domain, so it holds an independent view of the same rules.
- [E3](../../research/capture-engine/byte-retrieval.md): Chrome handed over every stylesheet body it measured, but the in-page route cannot read a cross-origin sheet's text.

## Scope

**In scope:** throwaway code on `spike/e11-css-source`, and a results page.

**Out of scope:** the rewriter ([B11a](../done/B11a-css-reference-rewriter.md)); computed-style capture as a feature; real pages beyond a handful of public stylesheets already used in other experiments.

## Target files

| File | Change |
|---|---|
| `spikes/css-source/` on the spike branch | (new, never merged) readers for each candidate, a corpus of pages, a runner |
| `docs/research/capture-engine/css-source.md` | (new) results |
| `docs/research/capture-engine/README.md`, `docs/README.md` index if one lists research | add the page |

## Steps

- [ ] Build a corpus of at least 40 small pages: inline and linked sheets, `@import` chains with media, `@layer`, `@supports`, `@container`, nested rules, `:is()` and `:where()`, vendor prefixes the engine rewrites, `url()` with relative, absolute and `data:` forms, `image-set()`, custom properties holding `url()`, constructed and adopted sheets, rules added with `insertRule`, a cross-origin sheet with and without CORS, and a sheet inside a shadow root and a frame.
- [ ] For each candidate, read the CSS in Chrome 158, Firefox 159 and WebKit 27.2. Score each against the harness's declaration reading (B5e). For pixels, the spike writes a plain HTML file per candidate (the text in one `style` element, resources left as written) and opens it with the harness.
- [ ] Record, for each candidate, what is lost: cross-origin sheets without CORS, rules the engine drops at parse time, `url()` resolution (does `cssText` return absolute addresses?), and size.
- [ ] Compare each candidate's declarations with the harness's own reading (`CSS.getStyleSheetText` in `resource-reads.ts` and `collectDeclarations` in `css.ts`, both in `packages/harness/src`). That reader is Chrome-only, so Firefox and WebKit runs score pixels only and say whether the styles score can reach 1 with the CSSOM text; `cssText` re-serializes values such as `rgb(31 78 160)`.
- [ ] Test the cost on a 1 MiB sheet and on 2,000 rules, in time and memory, in the saved-getters style of E10 (no `for...of`, no spread).
- [ ] State the recommendation and what [B11d](B11d-walker-reads-stylesheets.md) must change.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| Cross-origin sheet without CORS | The result says whether the text or only the rules can be read, and what the in-page route may do |
| A rule the engine drops at parse time | Listed, with whether the served text still holds it |
| `insertRule` and adopted sheets | Read only by the CSSOM candidate; recorded |
| Relative `url()` in a linked sheet | Resolved against the sheet's address in every candidate, or the gap named |
| `@import` with a media or layer condition | The condition survives or is named as lost |

## Acceptance criteria

The page states one recommended source, the resolution rule for `url()`, what the in-page route cannot read, and a cost figure. Each claim cites a corpus case. Unknowns are listed.

## Tests

None in the repository. The results page cites the command that reruns the spike.

## Verification

```sh
make check
```

## Docs to update

`docs/research/capture-engine/README.md` index, and the plan's section 9.1 row for E11 (record the result).

## Risks and open questions

- The corpus is ours, so it says nothing about real pages. Proposal: B11d adds a real-page measure when the Chrome step has one.
- Computed styles may be needed for state that no rule holds (a focused or hovered element). Proposal: out, since the plan names no such state.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

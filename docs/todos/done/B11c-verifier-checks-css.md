# B11c: Let the verifier's scan accept CSS that passes its own check

| Field | Value |
|---|---|
| ID | `B11c` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.2, 5.7 and 9.2 (row 11 onward); decisions D24 and D28 |
| Depends on | B9d, B9e |
| ADRs | None |
| Branch | `feat/b11c-verifier-checks-css` |
| PR title | `feat(core): let the tree match accept style text that passes an allowlist check` |
| Size | M planned (about 250 lines of source, 400 of tests); expect L |
| PR | — |

## Goal

Today `matchTrees` ([B9d](../done/B9d-browser-verifier.md)) treats every `style` attribute as a violation, and the serializer writes no `style` element. Teach it to accept `style` elements and attributes whose text passes a small allowlist check that shares no code with the rewriter ([B11a](../done/B11a-css-reference-rewriter.md)). This is the loosening that D28 allows "with evidence, when the styles todo needs `style` attributes", and it comes before the serializer writes any CSS ([B11b](B11b-serializer-writes-stylesheets.md)) so that no pull request releases an unchecked file.

## Context

- D28: the scan "loosens only with evidence, when the styles todo needs `style` attributes". The evidence here: E8's 14 CSS cases and E2's random sheets.
- [E8](../../research/capture-engine/skeleton-verification.md): "The verifier cannot judge CSS, so the styles step must rewrite it"; the anchor needs end characters per context. [E2](../../research/capture-engine/hostile-round-trip.md): the static verifier "shares the CSS scanner with the serializer", so the two cannot check each other.
- `packages/core/src/match.ts`: the scan and the exact tree comparison. The exact match already forces each style text to equal what the serializer meant to write, so the check is a second line.
- `packages/harness/src/scan.ts` has its own CSS token scan; B11c does not touch it, and B11b adds its allowlist rules there too if they differ.

## Scope

**In scope:** an allowlist scan of style text, called by `matchTrees` for `style` elements (HTML namespace only, inside `head`, `body` or a shadow template) and `style` attributes; the new violation names; tests with hand-built trees.

**Out of scope:** writing CSS ([B11b](B11b-serializer-writes-stylesheets.md)); `link` elements stay banned; SVG `style` stays banned with the other foreign elements ([B18](B18-svg-and-mathml.md)).

## Target files

| File | Change |
|---|---|
| `packages/core/src/match.ts` | call `cssViolation` for style text; stop flagging every `style` attribute |
| `packages/core/src/css-check.ts` | (new) `cssViolation(text): string \| undefined`, hand-written, no import of `css.ts` |
| `packages/core/test/css-check.test.ts`, `match.test.ts` | (new, extended) |
| `packages/harness/test/verify-browser.test.ts`, `hostile-cases-style.ts` | one case with real Chrome parse of an accepted style text; new cases beside the style rows |

## The allowlist (proposal)

Style text passes only if, after decoding escapes and reading by token: it holds no `@import`, `@namespace`, `@charset` or literal `<` (an escape such as `\3c ` is fine); every `url(` is `url("data:<allowed media type>;base64,<token or base64>")` with a double quote; no string is an address; no `image-set`, `-webkit-image-set`, `src()`, `cross-fade()`, `expression()`, `behavior` or `-moz-binding` appears; no `var()`, `attr()` or `if()` stands inside `url()` or an image function. Anything the check cannot tokenize is a violation. The allowed media types are a list in `css-check.ts` itself (PNG, JPEG, GIF, WebP, AVIF, WOFF2, WOFF, TTF, OTF), so the check shares no data with the serializer; a B11b test asserts that every type the serializer can write is on it.

## Steps

- [x] Write `css-check.ts` on its own tokenizer, so a bug in B11a cannot hide here.
- [x] Change `match.ts`: a `style` element or attribute is a violation only if `cssViolation` says so; name the violation (`css-violation` plus the path).
- [x] Leave the B9e style rows alone: the serializer still writes no CSS here, and [B11b](B11b-serializer-writes-stylesheets.md) and [B11e](B11e-inline-style-attributes.md) change them. Add the new cases next to them.
- [x] Test that the neutral value of B11a (`url("data:image/png;base64,iVBORw0KGgo=")`) is accepted.
- [x] Add E8's 14 CSS cases and 200 seeded mutations of an accepted sheet as hand-built trees.
- [x] Run each accepted tree through Chrome in `verify-browser.test.ts` and prove no request goes out (sealed, sinkholed session).

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `<style>a{color:red}</style>` | Accepted |
| `<style>a{background:url("data:image/png;base64,AAAA")}</style>` | Accepted |
| Same with single quotes or no quotes | Violation (the serializer writes none) |
| `url(x.png)`, `url("//h/x")`, `@import "x"`, `image-set("x" 1x)` | Violation each |
| A token moved into `url("TOKEN")` | Violation (no `data:` lead; E8) |
| `style` attribute `color:red` on an element in a frame | Accepted; the frame's tree is checked the same way |
| `style` element inside `svg` or `select` | Violation (foreign element, or not in the written tree) |
| Text with `\3c ` or `u\72l(` escapes | Decoded first; `u\72l(x)` is a violation |
| Style text over 1 MiB | Violation |
| A `style` element the intended tree lacks | Mismatch from the tree match, as before |

## Acceptance criteria

`matchTrees` accepts the clean cases and rejects every violation row, in Node and Bun; the Chrome cases make no request and run no code. The serializer still writes no CSS, so no released file changes.

## Tests

Unit tests in core with hand-built trees (at least 30 cases, one per row and per rejected construct), 14 E8 cases and 200 mutations, plus the Chrome cases. Measures: the offline check and the static scan of the harness on each accepted file. Planted fault: let `cssViolation` return `undefined` for `@import` and show the `@import` row fail.

## Verification

```sh
node --test packages/core/test/css-check.test.ts packages/core/test/match.test.ts
make ci
```

## Docs to update

Plan sections 5.2 and 5.7: add a dated note after the sentence that says any `style` attribute is a violation, and one under D28. Do not reword the decision row. Also `docs/agents/layout.md`.

## Risks and open questions

- **Two scanners.** Writing a second CSS reader adds code to keep in step. The alternative, sharing the rewriter's tokenizer, is what E2 warned against. Proposal: two.
- **Owner:** D28 says the loosening needs evidence; this todo supplies tests as that evidence. If the owner wants to see the E8 cases pass in the browser first, the Chrome cases above are the proof.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-06)

### What was built

- `packages/core/src/css-check.ts`: `cssViolation(text)`, an allowlist on its own small reader. It imports nothing from `css.ts`; the only shared name is `RECORD_LIMITS.textLength`. It reads comments, strings, at-rule names, hashes, numbers with units, names and functions, decodes escapes first, and refuses what it cannot read to the end. Details are in the header of the file and in `packages/core/README.md`.
- `packages/core/src/match.ts`: `style` left the banned elements. A `style` element must hold text only, and the joined text must pass `cssViolation`. A `style` attribute value must pass too. A failure is a `violation` whose detail starts with `css-violation in style element:` or `css-violation in style attribute:`, with the path of the element.
- Tests: `css-check.test.ts` (23 accepted rows, 51 refused rows, 200 seeded mutations in two properties), `match-css.test.ts` (the 14 CSS cases, frames, shadow templates, select, svg, mismatches) and `packages/harness/test/verify-css-browser.test.ts` (Chrome parses six accepted pages as meant, the saved file opens offline with no finding, and five refused pages are refused as Chrome reads them). Planted fault: the `@import` rows fail when the at-rule check is removed.
- The injected bundle was regenerated in its own commits, because core is part of it.

### Deviations and decisions of mine

- The 14 E8 cases were a spike script that is not in the repository. I rebuilt 14 cases from the description in `skeleton-verification.md` (three quote forms in `@font-face` and `background`, `image-set`, a token in a comment, a token moved into the address, an `@import` string, a relative url, a `text/css` import, and the neutral value). They are my reading of that page.
- The todo's hostile-case rows in `hostile-cases-style.ts` are unchanged. They run through `pack`, which still drops all CSS, so they cannot exercise this check until B11b. The Chrome file above covers the check instead.
- A `url()` passes as a fragment in any spelling (`url(#a)`, `url("#a")`, `url('#a')`, spaces inside), as B11f needs. A fragment inside `@font-face` is refused, because a font loads bytes (B11f neutralizes it too).
- The todo says no string is an address. An address inside an ordinary string is accepted, because every function that takes a string address is banned.
- Beyond the todo's list the check refuses `image()`, a literal NUL, a function name with a non-ASCII character, and any fragment `url()` in a font face. A parser may split a name at a non-ASCII character, or end a `u+` range after six digits, so those names are refused or read both ways.
- `style` elements directly inside `select`, `optgroup` or `option` are refused, as are `xmp`, `noembed`, `noframes`, `iframe`, `textarea`, `title` and `plaintext` there. Chrome's newer select parser keeps those as text where Firefox and WebKit read a real `style`.
- The detail text is `css-violation ...` and the failure `reason` stays `violation`; no new failure name was added to the public `VerifyFailure` type.

### Reviews

- First Opus review (security of the allowlist): five findings, all fixed with tests (fragment `url()` in `@font-face`; raw-text elements in `select`; NUL before `#`; non-ASCII function names; a `u+` token before `url(`).
- Second, independent Opus review: a bypass of the font-face rule through a `(`, `[` or function block that holds a `}` (the scope now follows a stack of blocks, as the syntax rules do), a false reject of rewriter output with a string cut by a line break (now read as a parser does; only a `url(` that holds one is refused), a `behavior` class name or value refused (now only as a property), two unicode-range and `#\` tokenizer differences, and an empty payload in B11e's table (changed to the neutral value). Each fixed with a test. New: `css-check-rewriter.test.ts` runs 600 seeded sheets through `rewriteCss` and expects the check to accept the output, and the mutations now reach inside the font face and media blocks.
- Readability review by a fresh reader: ten findings, fixed in their own commit (names, comments, one message builder).

### Still open

- The check accepts a fragment `url()` in image slots such as `background`, as B11f keeps it. A browser may fetch the document itself there; the scaffold's policy (`img-src data:`) is the second line. Owner question in the pull request.
- Chrome tests were run alone, one file at a time, because of the machine load. GitHub's `code` job runs `make ci` with Bun. Two Bun tests in `pack-limits.test.ts` timed out under local load before this change was in play (D143).
- No changeset (D23).

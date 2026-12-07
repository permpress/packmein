# B11h: A fragment-only `url()` is kept only in SVG reference properties

> **Decided 2026-12-07 (D165).** The owner decided that `url(#id)` is accepted only in `fill`, `filter`, `mask`, `clip-path` and the `marker` properties, and not in image slots such as `background`. This narrows D43, B11f and the check of B11c.

| Field | Value |
|---|---|
| ID | `B11h` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (row 11 onward, styles); decisions D43, D165 |
| Depends on | B11c, B11f |
| ADRs | None |
| Branch | `fix/b11h-fragment-url-svg-properties` |
| PR title | `fix(core): accept a fragment url() only in SVG reference properties` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

B11f keeps every `url(#id)` as written, and B11c's `cssViolation` accepts one in any slot. A browser may fetch the document itself for `background: url(#a)`. The owner chose to close that: the rewriter keeps a fragment-only `url()` only in a declaration whose property takes an SVG reference, and neutralizes it everywhere else. The verifier's check says the same, so the two cannot disagree.

## Context

- [B11f](B11f-keep-fragment-url-references.md): keeps the fragment-only form. This todo runs after it and narrows it.
- [B11c](../done/B11c-verifier-checks-css.md), "Still open": the check accepts a fragment in image slots, with the scaffold's `img-src data:` as the only backstop. D165 answers its question.
- `packages/core/src/css-check.ts`: `strippedAddress(...).startsWith('#')` near line 280, and `isInFontFace` for the one place a fragment is already refused.
- `packages/core/src/css.ts`, `css-tokens.ts`: where the rewriter sees the declaration's property name.
- Plan section 5.7 and the note under D28: the verifier's scan is stricter than the first plan text; this keeps it that way.

## Scope

**In scope:** a list `SVG_REFERENCE_PROPERTIES` in core, used by both the rewriter and `cssViolation`; the rewriter neutralizes a fragment-only `url()` in any other property or at-rule; the check refuses one there; tests in both; README.

**Out of scope:** `<use href="#a">` and other SVG attributes (B18); fragment links in HTML (kept by the serializer already); `url(#a)` inside a custom property value (`--x: url(#a)`), which is neutralized and tested, not decided further.

## Target files

| File | Change |
|---|---|
| `packages/core/src/rules.ts` | (new constant) `SVG_REFERENCE_PROPERTIES`: `fill`, `filter`, `mask`, `clip-path`, `marker`, `marker-start`, `marker-mid`, `marker-end` (the owner's list, D165) |
| `packages/core/src/css.ts`, `css-tokens.ts` | keep a fragment only where the declaration's property is in the list, after vendor prefixes and case are handled |
| `packages/core/src/css-check.ts` | accept a fragment only in the same properties; refuse it elsewhere with a `css-violation` detail that names the property |
| `packages/core/test/css.test.ts`, `css-check.test.ts`, `css-check-rewriter.test.ts`, `match-css.test.ts` | the cases below |
| `packages/harness/test/verify-css-browser.test.ts` | the accepted page uses a fragment in `fill` and `filter`; one refused page uses it in `background` |
| `packages/core/README.md` | the property list and the rule |

## Steps

- [ ] Check the dependencies: `ls docs/todos/done/B11c-*.md docs/todos/done/B11f-*.md` lists both. If B11f is still in `ready/`, stop: this todo changes its result.
- [ ] Decide the property list with one source of truth in `rules.ts`, and have both the rewriter and the check import it. B11c's check has no import from `css.ts` by design, so the list sits in `rules.ts`, which both may read.
- [ ] Decide how `-webkit-mask` and `mask-image` behave. D165 names `mask`; `mask-image` takes an image, so a browser may fetch the document for it. Keep both out of the list unless a Chrome test shows no request, and record the choice.
- [ ] Neutralize elsewhere: `background`, `background-image`, `border-image`, `list-style-image`, `cursor`, `content`, `src`, `image-set` and `@import` keep the rule B11a has today.
- [ ] Write the cases below and run the Chrome page test.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `fill: url(#a)`, `filter: url("#b")`, `clip-path: url('#c')` | Kept as written; the check accepts |
| `marker-start: url(#m)`, `marker: url(#m)` | Kept |
| `background: url(#a)` and `background-image: url(#a)` | Neutralized by the rewriter; refused by the check if present in a file |
| `fill: url(#a) red` (a fallback colour) | Kept |
| `FILL: URL(#a)` and `fill: u\72l(#a)` | Same as lower case: property names and function names are read case-insensitively and decoded |
| `mask: url(#a)` | Kept |
| `-webkit-mask: url(#a)` and `mask-image: url(#a)` | The state the decision in the steps gives, tested for both |
| `fill: image-set(url(#a) 1x)` | Neutralized |
| `@font-face { src: url(#a) }` | Refused, as in B11c |
| `fill: url(#a)` inside `@media`, `@supports`, `@layer` | Kept |
| `--x: url(#a)` | Neutralized |
| `fill: url(#a), url(//evil/x)` | Only the fragment is kept; the other is neutralized |

## Acceptance criteria

The rewriter and `cssViolation` give the same answer for every row: whatever the rewriter writes, the check accepts, and a fragment in `background` is refused. Existing B11c rows that accepted `background: url(#a)` are changed on purpose and the commit message lists them.

## Tests

At least 16 core cases across the four test files. `css-check-rewriter.test.ts` (600 seeded sheets) gains fragment-bearing pieces in both allowed and refused properties. One Chrome page test as above. Planted fault: let the check accept a fragment in any property; the `background` rows must fail.

## Verification

```sh
pnpm --filter @packmein/core exec node --test test/css.test.ts test/css-check.test.ts test/css-check-rewriter.test.ts test/match-css.test.ts
make check
make test
```

## Docs to update

`packages/core/README.md`; plan section 4 note for D43; B11f and the "Still open" line of B11c point here.

## Risks and open questions

- `stroke` takes a reference like `fill` but is not in the owner's list. Keep it out, and ask in the pull request whether to add it.
- A real page may style an image slot with a fragment (a CSS-drawn SVG `background: url(#grad)` is invalid anyway: a fragment alone names the document). The loss of such a reference is a fidelity loss only; say so in the README.
- The core bundle is committed into the injected script. Regenerate it in its own commit, as B11c did.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

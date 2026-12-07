# B11a: Rewrite the references in a piece of CSS, by token

> **Note, 2026-12-05:** the walker will pass this function CSSOM `cssText`, which keeps relative addresses as written and respells values (`rgb(238, 51, 51)`, longhands), so `baseUrl` is always set for sheets read from a page; nothing here changes. ([E11 results](../../research/capture-engine/css-source.md); recommended, awaiting owner)

| Field | Value |
|---|---|
| ID | `B11a` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.7, 6 and 9.2 (row 11 onward, the styles todo); decisions D24 and D28 |
| Depends on | B9a |
| ADRs | [0002](../../decisions/0002-mit-clean-implementation.md), [0003](../../decisions/0003-read-copyleft-source-for-ideas.md) |
| Branch | `feat/b11a-css-rewriter` |
| PR title | `feat(core): rewrite the references in CSS by token` |
| Size | M planned (about 300 lines of source, 500 of tests). B9a to B10 ran 3 to 6 times their plan, so expect L; the split from B11b and B11c is already made, so do not add more to this one |
| PR | — |

## Goal

Add one pure function to `@packmein/core`. It reads CSS text with the `css-tree` tokenizer and returns segments (`CssSegment[]`, B8). Each `url()` and string address that a route can map to a handle becomes a handle, and anything else that could load or break out is neutralized. Nothing calls it from the serializer yet; [B11b](../done/B11b-serializer-writes-stylesheets.md) does.

## Context

- Plan section 6: `css-tree` tokenizer in core. Section 5.7: remove what cannot be embedded; allow a loaded resource only as `data:`.
- [E2 serializer table](../../research/capture-engine/hostile-round-trip.md): "Scan CSS by tokens, with escapes decoded; neutralize `@import`, remote strings, and `var()`, `attr()` or `if()` inside image functions" (pattern replacement let requests through); "Join all text of a `style` element before rewriting"; leave no `<` in style text that could open markup. 2,515 of 4,000 random sheets made a request before the rewrite and none after.
- [E8, CSS section](../../research/capture-engine/skeleton-verification.md): a token is written only as `url("data:<type>;base64,<token>")` with a double quote; other forms were rejected by the anchor. The page's own relative `url()` made a `file:` request, so the rewriter must remove it.
- [B8](../done/B8-record-and-report-types.md): `CssSegment = string | { resource }`; `RECORD_LIMITS.textLength` bounds a string segment.
- [B5e](../done/B5e-resources.md) `packages/harness/src/css.ts`: the harness's own CSS tokenizer; the rewriter must not import from the harness.

## Scope

**In scope:** the `css-tree` dependency; `rewriteCss` and its types in `packages/core/src/css.ts`; the context of each reference (`image`, `font`); tests with a fake resolver.

**Out of scope:** writing `style` elements ([B11b](../done/B11b-serializer-writes-stylesheets.md)); the verifier's own CSS check ([B11c](../done/B11c-verifier-checks-css.md)); reading sheets from a page ([B11d](B11d-walker-reads-stylesheets.md)); fetching bytes ([B12b](B12b-page-fetch-and-images.md)); computed styles.

## Target files

| File | Change |
|---|---|
| `packages/core/package.json`, `pnpm-lock.yaml` | `css-tree` at an exact version at least seven days old |
| `packages/core/src/css.ts` | (new) `rewriteCss`, `CssReference`, `CssRewrite` |
| `packages/core/src/records.ts`, `items.ts`, `limits.ts` | `CssSegment` object form gains `context`; the item copy and the bounds check read it |
| `packages/core/src/index.ts` | export `rewriteCss`, `rewriteSegments` and the types; every new export is read by a test |
| `packages/core/test/css.test.ts`, `css-random.test.ts` | (new) edge-case rows; seeded random sheets |
| `docs/agents/layout.md`, `packages/core/README.md` | name the module and the dependency |
| `scripts/check-licenses.mjs` allow-list, if it needs a line | `css-tree` (MIT), `mdn-data` (CC0-1.0), `source-map-js` (BSD-3-Clause) |

## The exported names

Shapes are proposals.

```ts
export type CssReferenceContext = 'image' | 'font'
export interface CssReference { address: string; context: CssReferenceContext }
export interface NeutralizedPart { what: 'reference' | 'import' | 'removed'; name: string }
export interface CssRewrite { segments: CssSegment[]; neutralized: NeutralizedPart[] }
/**
 * `baseUrl` resolves a reference; `handleFor` decides whether the route can supply its bytes.
 * Without `baseUrl`, or when `handleFor` returns undefined, the reference is neutralized. `'omit'` removes
 * a font `src` entry silently (a font the page never used); `what` tells the serializer which loss to note.
 * The output is stable: rewriting it again changes nothing.
 */
/** The same pass over text that handles already split, for the serializer: a handle counts as one opaque, valid `url()` of its context, so no run is rewritten out of context. */
export function rewriteSegments(segments: readonly CssSegment[]): CssRewrite
export function rewriteCss(
  css: string,
  options: { baseUrl?: string; handleFor?: (reference: CssReference) => ResourceHandle | 'omit' | undefined },
): CssRewrite
```

## Rules (proposals unless a source is named)

- A plain `url()` token is a reference. Its context is `font` inside an `@font-face` `src` descriptor and `image` elsewhere. `image-set()`, `-webkit-image-set()`, `src()` and `cross-fade()` are neutralized whole: their strings are addresses that a handle cannot replace, and the verifier check ([B11c](../done/B11c-verifier-checks-css.md)) bans them. A resolved handle is written as the segment `{ resource, context }` (this todo widens `CssSegment` so that the object form carries `context: 'image' | 'font'`); the serializer writes the text around it (B11b). Quotes and spaces of the original are dropped.
- A neutralized reference becomes `url("data:image/png;base64,iVBORw0KGgo=")`, the eight-byte PNG signature as an image address. It loads nothing and keeps the declaration valid, so the cascade is unchanged. The harness's offline scan accepts only `data:` addresses that have an allowed type, which is why the neutral value names one, and core's `DATA_ADDRESS` in `match.ts` needs at least one base64 character, which is why it has a payload. [B11c](../done/B11c-verifier-checks-css.md) tests that the verifier accepts it, and [B11b](../done/B11b-serializer-writes-stylesheets.md) tests the offline scan. In `@font-face` it fails to load and the next `src` entry applies. Proposal; the alternative, removing the declaration, can change which rule wins.
- `@import`, `@namespace` and `@charset` are removed whole. A route that wants an imported sheet supplies it as its own record (B11d). Removing `@namespace` only widens selectors in an HTML document.
- `var()`, `attr()` and `if()` inside `url()` or an image function: neutralized (E2). Elsewhere (`content: attr(href)`) they stay. Custom property values that hold `url()` tokens are rewritten like any other, since the tokens are the same.
- Legacy loaders (`expression()`, `behavior`, `-moz-binding`) are removed with their declaration.
- Every `<` becomes `\3c ` and every `-->` and `<!--` is covered by it, so style text cannot open markup (E2). Comments are kept as inert text only if they hold no `<`.
- Escapes are decoded before a name is compared, so `u\72l(` and `\75rl(` are `url(`.
- The joined string text of one sheet must stay within `RECORD_LIMITS.textLength` (1 MiB, D25; `items.ts` refuses more), so the function throws `INVALID_INPUT` over it. It never splits.
- An unterminated string, comment or `url(` at the end of the text is closed, not passed on (a closed `url(` is neutralized).

## Steps

- [x] Check the licences of `css-tree` and its dependencies with `scripts/check-licenses.mjs`; pick an exact version at least seven days old; confirm that the tokenizer imports without the large data files (unverified; if it does not, record the bundle size and ask the owner before accepting it, since the injected bundle includes core).
- [x] Write `css.ts` on the tokenizer only, with no recursion, and with no Node or DOM import (the code also runs in the injected bundle, after the walk).
- [x] Write the edge-case tests, then a seeded generator in the style of E2's 4,000 sheets.
- [x] Re-export and document.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `a{background:url(x.png)}` with a resolver that returns `h1` | `a{background:`, `{resource:'h1', context:'image'}`, `}` as three segments; address resolved against `baseUrl` |
| The same with no `baseUrl` | `url("data:image/png;base64,iVBORw0KGgo=")`; `neutralized` lists the address as `reference` |
| `u\72l(//evil.test/x)`, `URL( "x" )`, `url(x y)` (a bad-url token) | Neutralized in each case |
| `image-set("a.png" 1x, url(b.png) 2x)` | Neutralized whole (one `reference` entry); no handle asked for |
| `@import url(x.css); @import "y.css" layer(z);` | Both removed, `import` each |
| `@font-face{src:local(Foo),url(f.woff2) format("woff2")}` | `local()` kept; the url is a `font` reference |
| `background:image-set(var(--a) 1x)` and `url(attr(x))` | Neutralized |
| `content:"url(not-a-reference)"` and `/* url(x) */` | Left as written, not references |
| `</style><script>` and `<!--` in a string or comment | `<` written as `\3c `; no `<` in any output segment |
| A sheet over 1 MiB | `INVALID_INPUT` naming the limit |
| `handleFor` returns `'omit'` for one `src` entry | That entry is removed with its `format()`; the others stay; no `neutralized` entry |
| Output run through `rewriteCss` again | Identical segments (`url("data:image/png;base64,iVBORw0KGgo=")` is left alone) |
| `@namespace url(x);` | Removed |
| `content: attr(href)` | Left as written |
| `\0`, a lone surrogate, a text ending inside a string | No throw; closed output |
| 2,000 seeded random sheets | No output string contains `@import`, a `url(` that is not the neutral value, an unresolved reference or `<`; text outside removed at-rules and neutralized references is unchanged |

## Acceptance criteria

`rewriteCss` meets every row above on Node and Bun. It imports nothing from Node or a browser. `make ci` passes, including the licence and unused-code checks.

## Tests

`packages/core/test/css.test.ts` (one case per row, plus the context of each reference) and `css-random.test.ts` (2,000 seeds, the same property check as E2). No browser: the effect of the output in Chrome is proved by [B11b](../done/B11b-serializer-writes-stylesheets.md) with the harness's resource and style measures and the offline check. Planted fault: change one rule to skip the escape decoding and show the `u\72l(` case fail.

## Verification

```sh
node --test packages/core/test/css.test.ts packages/core/test/css-random.test.ts
make ci
```

## Docs to update

`docs/agents/layout.md`, `packages/core/README.md`, and plan section 6 (state that `css-tree` is now in core) and section 9.2.

## Risks and open questions

- **Bundle size.** The page bundle carries core. Measure what importing the `css-tree` tokenizer adds with the bundler once B10 has one (until then, with esbuild by hand) and say so in the PR. This todo does not depend on B10. Alternative: a hand-written tokenizer, which the plan did not choose. The owner decides if the cost is high.
- **Neutral value.** `url("data:image/png;base64,iVBORw0KGgo=")` is our proposal. A Chrome check in B11b must confirm that it makes no request in each engine.
- **No `calc()` or `var()` evaluation.** A reference built from custom properties is neutralized only inside `url()` or an image function. Elsewhere it is left, and a `url()` built from `var()` cannot load anyway.
- **Cascade layers and `@import` conditions** are inlined by the route, not here. See E11.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-05)

### What was built

- `rewriteCss` and `rewriteSegments` in `packages/core/src/css.ts`, with the token helpers in `css-tokens.ts` and the output builder in `css-output.ts`. They import only `css-tree/tokenizer`, no Node or DOM module, and use no recursion. `types/css-tree.d.ts` declares the tokenizer, because `css-tree` ships no types and `@types/css-tree` does not declare the `css-tree/tokenizer` entry.
- Dependency: `css-tree` 3.2.1 (MIT, published 2026-03-05), with `mdn-data` 2.27.1 (CC0-1.0) and `source-map-js` 1.2.4 (BSD-3-Clause, 2026-11-19). All are on the allow-list, and `pnpm` accepted the lockfile under the seven-day minimum release age. The tokenizer entry pulls in none of the `mdn-data` files. Bundled with esbuild 0.28.2, the rewriter and tokenizer alone are 15.9 KB minified (5.6 KB gzip); all of core is 59.9 KB. This is by hand, as B10's bundler does not carry it yet, and it needs no owner decision.
- `CssSegment`'s resource form now holds `context: 'image' | 'font'`. `copyItem` and `boundsViolation` read it; tests that build such segments were updated.
- Tests: `css.test.ts` (one case per table row and one per review finding) and `css-random.test.ts` (2,000 seeded sheets built from pieces with known output, 2,000 of token soup checked by reading the output with the tokenizer, and 2,000 that run through `rewriteSegments` unchanged). Planted fault: reading the raw function name instead of the decoded one fails the `u\72l(` rows and both random tests. Bun ran the same tests.

### Deviations and decisions of mine

- A removed `@import`, `@namespace` or `@charset` leaves `/**/`, so the tokens on both sides cannot join into a `url(`. Away from the start of a statement (or inside a group) only the keyword goes.
- A removed stray `expression()` leaves `()`. Writing nothing let `/` and `*` join into a comment that swallowed a string's closer (first review, blocker).
- `<` as a delimiter is written `\3c /**/`; `<!--` between rules is written `/**/`, elsewhere `\3c !--/**/`; a comment that holds a `<` becomes `/**/`. `<` inside strings, names and hashes becomes the escape in place.
- The tokenizer ends a bad url at the first `)`, so `url(attr(x))` leaves a stray `)` after the neutral value and the declaration stays invalid in a browser.
- The image functions neutralized whole are `image-set`, `-webkit-image-set`, `image`, `src`, `cross-fade` and `-webkit-cross-fade`. Property names `behavior`, `-ms-behavior` and `-moz-binding` are removed with their declaration.
- An unterminated `url(` or a `url(` with anything but one closed string is neutralized, as the todo says. A fragment-only address (`url(#id)`) goes through `baseUrl` like any other and is neutralized when no handle comes.
- `rewriteSegments` refuses (`INVALID_INPUT`) a handle that sits inside a string, comment, name or unquoted `url(`, or right after a name, `@`, `#` or an escape that ends a name, because written as `url(` it would join them. NUL is replaced by U+FFFD before any mark is inserted.

### Reviews

- First Opus review: a blocker (the `expression()` removal above), the `<` fidelity problems, a name-join gap, a size note and the fragment question. The blocker and the joins were fixed with tests.
- Readability review (fresh reader; the subagent tool was not used, so it read as itself): ten findings; eight fixed in their own commit, `startDeclaration` and a `skipWhitespace` helper left.
- Second Opus review: a blocker (omitting the last font `src` entry dropped the `;` and joined tokens into a live `url(`), an at-rule removal that ate a `;` mid-statement, a `<!--` in a prelude, unbounded name length, name-join parity and an escaped trailing space. All fixed with tests; the random tests now omit font entries.

### Still open

- Decided by the owner (relayed 2026-12-05, D42): accept the `<` fidelity loss for now. Every delimiter `<` becomes the name `\3c`, so a range query such as `@media (width < 600px)` becomes invalid and its rules never apply (a loss of fidelity, not of safety).
- Decided by the owner (relayed 2026-12-05, D44): accept the refusal for now. A sheet of about 300 KB that is dense with unresolved references grows past `RECORD_LIMITS.textLength` when each `url()` becomes the neutral value, and is refused.
- A sheet that ends inside an at-rule or selector prelude (`@media x`) is left open there, so text that B12d hoists after it would become its block. Decided 2026-12-05 (D79): the owner chose 'Close in B12d (Recommended)'. [B12d](../ready/B12d-fonts.md) closes the open sheet before it appends hoisted fonts.
- `rewriteSegments` does not check that a handle's context fits where it stands. Decided 2026-12-05 (D80): the owner chose 'Yes, B11b checks it (Recommended)'. [B11b](../done/B11b-serializer-writes-stylesheets.md) gains the check.
- Decided (D43): keep `url(#id)` as written (it loads nothing). Follow-up needed: today it is resolved against `baseUrl` and neutralized when no handle comes, which breaks SVG filters, clip-paths and gradients styled from CSS.
- No changeset (D23): the owner decides when core's surface ships.
- `make ci`: see the pull request.
- Changed 2026-12-07 (D164): a sheet over the limit only after the rewrite is dropped alone, not refused. [B11g](../ready/B11g-oversized-sheet-is-dropped-alone.md). The fragment rule of D43 is narrowed to SVG reference properties (D165, [B11h](../ready/B11h-fragment-url-in-svg-reference-properties-only.md)).

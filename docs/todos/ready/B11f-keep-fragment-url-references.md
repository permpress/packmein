# B11f: Keep a CSS `url(#id)` that loads nothing

> **Note, 2026-12-07 (D165).** The owner narrowed D43: a fragment-only `url()` stays only in SVG reference properties (`fill`, `filter`, `mask`, `clip-path`, `marker*`). This todo is unchanged and may be built as written; [B11h](B11h-fragment-url-in-svg-reference-properties-only.md) then limits it to those properties.

| Field | Value |
|---|---|
| ID | `B11f` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.7 and 9.2 (row 11 onward, styles); decision D43 |
| Depends on | B11a |
| ADRs | None |
| Branch | `feat/b11f-keep-fragment-url` |
| PR title | `feat(core): keep a url() whose value is only a fragment` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Make core's CSS rewriter keep `url(#id)` as written. A reference that starts with `#` points inside the same document and loads nothing; `fill: url(#gradient)`, `filter: url(#blur)` and `mask: url(#m)` on SVG need it. The owner decided this on 2026-12-05 (D43). B11a ([PR #62](https://github.com/permpress/packmein/pull/62)) merges first and neutralizes such a reference; this follow-up changes that.

## Context

- [B11a](../done/B11a-css-reference-rewriter.md): `rewriteCss` and its neutralizing rules. PR #62 was not merged when this todo was written, so the link pointed to `ready/`. B11a is now in `done/`: read its Implementation Record before you start.
- D43, and D42 and D44 (the other accepted B11a limits).
- [E8, CSS section](../../research/capture-engine/skeleton-verification.md): a token is written only as `url("data:<type>;base64,<token>")`; the anchor rejects other forms. A kept `url(#id)` must therefore be a form that the verifier and the offline scan accept, which [B11c](../done/B11c-verifier-checks-css.md) decides.

## Scope

**In scope:** `rewriteCss` keeps a `url()` (quoted or not) whose value, after CSS escapes are decoded and surrounding whitespace is removed, starts with `#`; tests, including the hostile cases below.

**Out of scope:** the verifier's rule for a kept `url(#id)` ([B11c](../done/B11c-verifier-checks-css.md): it must accept this form, and this todo says so in its Risks); `<a href="#x">` (the serializer already keeps fragment links in the document); SVG elements, which [B18](B18-svg-and-mathml.md) holds.

## Target files

| File | Change |
|---|---|
| `packages/core/src/css.ts` | keep a `url()` that loads nothing |
| `packages/core/test/css.test.ts` | the cases below |
| `packages/core/README.md` | the rule |

## Steps

- [ ] Decide the test from B11a's tokenizer output: the decoded value starts with `#` and no `baseUrl` resolution is applied first.
- [ ] Keep such a `url()` as written (the original spelling), in every place B11a handles a `url()`.
- [ ] Add the cases below, each with its neutralized counterpart (the same shape with `http:` or a relative path).
- [ ] Say in the README which forms are kept.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `fill: url(#a)` and `fill: url("#a")` | Kept as written |
| `@import url(#a)` | Neutralized: an import loads a sheet, and a fragment names none |
| `@font-face { src: url(#a) }` | Neutralized: a font loads bytes |
| `background: image-set(url(#a) 1x)` | Neutralized: `image-set` is neutralized by design |
| `url(\23 a)` and `url(\000023a)` (escaped `#`) | Decoded first, so kept as a fragment |
| `url( #a )`, `url(\n#a\t)` and `url(" #a")` | Whitespace handling as the CSS tokenizer reads it; kept when the decoded value starts with `#` after whitespace is dropped, and tested against the tokenizer |
| `url(#a)` with a `baseUrl` set | Kept; not resolved against the base |
| `url(x.png#a)` and `url(/p#a)` | A reference with a fragment, not a fragment-only one: handled as before |
| `url(##a)` and `url(#)` | Kept: the decoded value starts with `#`; the tests state the result for each, so a reader sees the rule |
| A reference that is `#` only after resolution against a base (a base that ends in `#`) | Resolved first; it is not fragment-only as written, so not kept |
| `url(#a)` inside `@media`, `@supports` or `@layer` blocks | Kept |
| A string address outside `url()` that starts with `#` (`src: "#a"`) | Handled as B11a handles a string address |
| Hostile mixes: `url(#a)` next to `url(//evil/x)` in one declaration | Only the fragment-only reference is kept |

## Acceptance criteria

`rewriteCss` keeps every fragment-only `url()` and neutralizes everything else as B11a does. The hostile cases pass. `make ci` passes.

## Tests

At least 15 cases in `packages/core/test/css.test.ts`. Planted fault: keep every `url()` that contains `#` and show that the `x.png#a` and `@import` rows fail.

## Verification

```sh
pnpm --filter @packmein/core exec node --test test/css.test.ts
make ci
```

## Docs to update

`packages/core/README.md`; plan section 9.2; B11a's link here once it is in `done/`.

## Risks and open questions

- **The verifier must accept the kept form.** B11c's check is an allowlist; confirm that a fragment-only `url()` passes it and the offline scan, or this todo makes the file fail verification. Add the case to B11c if it is not there.
- **A kept `url(#id)` inside `@import`, `@font-face` and `image-set`** is neutralized, not kept, because those load bytes; the rows above fix the rule.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

# B11e: Keep inline `style` attributes

> **Note, 2026-12-05:** E11 did not test the `style` attribute; the base rule it found (document `baseURI`, which honors `<base href>`) is the proposed one for its `url()`, and pixels must prove it. ([E11 results](../../research/capture-engine/css-source.md); recommended, awaiting owner)

| Field | Value |
|---|---|
| ID | `B11e` |
| Status | `ongoing` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.7 and 9.2 (row 11 onward); decisions D24 and D28 |
| Depends on | B11b |
| ADRs | None |
| Branch | `feat/b11e-inline-style-attributes` |
| PR title | `feat(core): write inline style attributes through the CSS rewriter` |
| Size | M planned (about 200 lines of source, 350 of tests); expect L |
| PR | — |

## Goal

Stop dropping the `style` attribute. An element's inline declarations pass through `rewriteCss`, take tokens for their resources, and are written as a `style` attribute that the verifier ([B11c](../done/B11c-verifier-checks-css.md)) accepts.

## Context

- D24 drops every `style` attribute with `style-dropped`; `keptAttributeValue` in `serialize.ts` does it. D28: the attribute loosening waits for the styles todo.
- `AttributeValue` is `string | { resource }` ([B8](../done/B8-record-and-report-types.md)). An inline `background:url(x.png)` has a reference inside a longer string, so the existing forms cannot carry its handle.
- [E8](../../research/capture-engine/skeleton-verification.md): "Tokens inside `style` attributes and after CSS escapes" were not tried. In an attribute the token's end is `&quot;`, which the anchor accepts.
- The `state` fixture's hand-written file shows a canvas drawn as a background of data in a `style` attribute; [B16](B16-canvas-to-image.md) generates such an attribute.

## Scope

**In scope:** a third `AttributeValue` form, `{ css: CssSegment[] }`, accepted only for the `style` attribute; the serializer's escaping of it; the verifier check of the written attribute; the B9e attribute rows.

**Out of scope:** the walker's read of `style` attributes ([B11d](B11d-walker-reads-stylesheets.md)); `style` on foreign elements ([B18](B18-svg-and-mathml.md)); the serializer's own generated styles (B16 uses this mechanism).

## Target files

| File | Change |
|---|---|
| `packages/core/src/records.ts`, `items.ts`, `limits.ts` | `AttributeValue` gains `{ css }`; copy and bounds check |
| `packages/core/src/serialize.ts` | `keptAttributeValue` handles `style`: string values go through `rewriteCss`, `{ css }` values write tokens; `style-dropped` only for what the rewriter removes |
| `packages/core/src/skeleton.ts` | none expected; confirm `checkTokens` accepts the escaped-quote end in attribute text |
| `packages/core/src/pack.ts`, `items.ts` | `capturedStrings` and the item copy handle `{ css }` values |
| `packages/core/test/serialize-style-attribute.test.ts` | (new) |
| `packages/harness/test/hostile-cases-style.ts` | the attribute row (`css-remote-in-a-style-attribute`) becomes neutralized |
| `packages/harness/test/style-browser.test.ts` | one page with inline background and font-size, scored |

## Steps

- [ ] Add the `{ css }` form and its bounds (the segment limit of `RECORD_LIMITS.textLength` applies to the joined text; proposal).
- [ ] Write the attribute: HTML-escape the text (`&`, `"`, `<`), keep `url("data:...;base64,TOKEN")` with the quote written as `&quot;`.
- [ ] A plain string value for `style` is rewritten with no `baseUrl`, so its references are neutralized and noted `reference-dropped`.
- [ ] Prove in Chrome that a released file shows the declarations and makes no request.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `style="color:red"` as a string | Written as is; no loss |
| `style="background:url(x.png)"` as a string | `url("data:image/png;base64,iVBORw0KGgo=")`; `reference-dropped` |
| `{ css: ['background:', {resource:'h', context:'image'}] }` with a PNG | `style="background:url(&quot;data:image/png;base64,TOKEN&quot;)"`; one token |
| A `{ css }` value on `class` or on a foreign element | `INVALID_INPUT` for the first; the second is dropped with the foreign element |
| `style="x&quot;onload=1"` and a value with `"` and `<` | Escaped; the tree match passes; no handler |
| Two `style` attributes on one element | The first kept, the second `attribute-dropped` (existing rule) |
| Empty `style=""` | Omitted, no loss |
| Over `attributeLength` | `INVALID_INPUT` as other attributes |

## Acceptance criteria

The `state` fixture's hand-written `saved.html` idea (a background in `style`) packs from records and passes the offline check. Inline styles in a page show the same boxes and pixels as live. The styles measure reads only style sheets, so it cannot score attributes. A token in an attribute is replaced once and only there.

## Tests

E8 left tokens inside `style` attributes untried. This todo adds that attack set: E8's 14 CSS cases rewritten as attributes (token moved to `url("TOKEN")`, single quotes, unquoted, after `&#`, after a CSS escape) and 100 seeded mutations, all through `pack` and the real verifier. Core cases for each row (at least 15, Node and Bun) come in addition. Harness: Chrome end-to-end with boxes and pixels on a page with three styled elements. Planted fault: skip the HTML escaping of the attribute value and show the quote-breakout row fail.

## Verification

```sh
node --test packages/core/test/serialize-style-attribute.test.ts
make ci
```

## Docs to update

Plan sections 5.2 and 5.7: a dated note, as in B11c, and `packages/core/README.md`. Do not reword D28.

## Risks and open questions

- **A third attribute form** widens a published type. Alternative: the walker turns each inline style with a reference into a one-element sheet with an attribute selector, which changes specificity. Proposal: the third form.
- **Order of rewriting and escaping** decides whether an escaped quote can end the value early; the hostile cases above must show it cannot.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

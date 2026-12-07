# B11e: Keep inline `style` attributes

> **Note, 2026-12-05:** E11 did not test the `style` attribute; the base rule it found (document `baseURI`, which honors `<base href>`) is the proposed one for its `url()`, and pixels must prove it. ([E11 results](../../research/capture-engine/css-source.md); recommended, awaiting owner)

| Field | Value |
|---|---|
| ID | `B11e` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.7 and 9.2 (row 11 onward); decisions D24 and D28 |
| Depends on | B11b |
| ADRs | None |
| Branch | `feat/b11e-inline-style-attributes` |
| PR title | `feat(core): write inline style attributes through the CSS rewriter` |
| Size | M planned (about 200 lines of source, 350 of tests); expect L |
| PR | [#109](https://github.com/permpress/packmein/pull/109) |

## Goal

Stop dropping the `style` attribute. An element's inline declarations pass through `rewriteCss`, take tokens for their resources, and are written as a `style` attribute that the verifier ([B11c](../done/B11c-verifier-checks-css.md)) accepts.

## Context

- D24 drops every `style` attribute with `style-dropped`; `keptAttributeValue` in `serialize.ts` does it. D28: the attribute loosening waits for the styles todo.
- `AttributeValue` is `string | { resource }` ([B8](../done/B8-record-and-report-types.md)). An inline `background:url(x.png)` has a reference inside a longer string, so the existing forms cannot carry its handle.
- [E8](../../research/capture-engine/skeleton-verification.md): "Tokens inside `style` attributes and after CSS escapes" were not tried. In an attribute the token's end is `&quot;`, which the anchor accepts.
- The `state` fixture's hand-written file shows a canvas drawn as a background of data in a `style` attribute; [B16](../ready/B16-canvas-to-image.md) generates such an attribute.

## Scope

**In scope:** a third `AttributeValue` form, `{ css: CssSegment[] }`, accepted only for the `style` attribute; the serializer's escaping of it; the verifier check of the written attribute; the B9e attribute rows.

**Out of scope:** the walker's read of `style` attributes ([B11d](../ready/B11d-walker-reads-stylesheets.md)); `style` on foreign elements ([B18](../ready/B18-svg-and-mathml.md)); the serializer's own generated styles (B16 uses this mechanism).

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

- [x] Add the `{ css }` form and its bounds (the segment limit of `RECORD_LIMITS.textLength` applies to the joined text; proposal).
- [x] Write the attribute: HTML-escape the text (`&`, `"`, `<`), keep `url("data:...;base64,TOKEN")` with the quote written as `&quot;`.
- [x] A plain string value for `style` is rewritten with no `baseUrl`, so its references are neutralized and noted `reference-dropped`.
- [x] Prove in Chrome that a released file shows the declarations and makes no request.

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

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-07)

### What was built

- `AttributeValue` has a third form, `{ css: CssSegment[] }`, accepted for the attribute name `style` only. Any other name is refused with `INVALID_INPUT` when the operation is copied. `src/segments.ts` copies and bounds the segments for both stylesheet records and attributes.
- `serializeFrame` writes a `style` attribute from a string or a `{ css }` value. It runs the text through `rewriteSegments` as a declaration list (new option `isDeclarationList`), so a legacy loader that starts the text or follows a `;` is removed as it is inside a rule. Handles take tokens and are written as `url("data:TYPE;base64,TOKEN")`; the attribute writer escapes the quotes as `&quot;`, which the anchor already accepts.
- The reader counts `{ css }` values (`stream.ts`), the nonce avoids their text (`pack.ts`), and the late frame comparison knows the new form (`frame-check.ts`).
- Tests:
  - `serialize-style-attribute.test.ts` covers every row of the edge-case table, 14 attacks moved into attributes, and 100 seeded mutations.
  - `pack-style-attribute.test.ts` and the rewriter cases in `css.test.ts` cover the packer and the new option.
  - The hostile cases run in Chrome through the changed B9e rows. The four Chrome end-to-end tests (boxes and pixels against a hand-written page, a remote reference, a moved token, ten hostile attribute strings) are in a second pull request, because this one passed about 900 changed lines (D169).
- The B9e row `css-remote-in-a-style-attribute` is now `rewriter`, with `reference-dropped`.
- Planted fault: removing the `"` escape in `escapeAttribute` fails 18 tests, the quote-breakout row among them.

### Deviations and decisions

- Bound of a `{ css }` value: the joined length, with each handle counted by the longer of its name and `HANDLE_WRITTEN_LENGTH`, must stay within `RECORD_LIMITS.textLength`. A plain string keeps the `attributeLength` bound of other attributes.
- A string or `{ css }` value that is empty after rewriting is left out with no loss. A lone `{ resource }` value for `style` is dropped with `style-dropped`.
- The serializer runs `cssViolation` on the final attribute text and drops the attribute with `style-dropped` if it fails. The rewriter and the check disagree on a loader after a `}` (`x:1}behavior:y`), and without this one such attribute would fail the whole pack. The same disagreement exists for sheets and is not changed here.
- Text that grows past the limit once escaped costs the attribute only (`style-dropped`). Sheets still throw `INVALID_INPUT` until B11g (D164). The rewriter's overflow is now a `CssTooLongError`, a subclass of `PackmeinError` with the same code.
- `split` in the nesting repair refuses a parent whose `style` holds a token, because both halves would repeat it. The pack then fails with `output refused`, not with `UNSAFE_OUTPUT` from the token check.
- A fragment `url(#id)` in a style string is neutralized like any other reference, because no base address is given (D43, B11f and D165 own the change).
- The `state` fixture's `saved.html` idea (a background in `style`) is covered by a page with the `image` fixture's PNG instead of the fixture itself, because the fixture needs canvas state (B16).
- Three expectations from earlier todos assumed that every `style` attribute is dropped, and the first CI run found them. The hostile-fuzz oracle no longer lists `style` among the attributes the packer never writes: it accepts a `style` that holds no markup, no at-rule and no `url()` but an image or font data address, and its self-test plants loading, markup and at-rule styles. The `body-handler-and-style-attributes` row now expects the neutralized style and `reference-dropped`. The `snapshot-walk` test expects the attribute kept and only the `style` element dropped.
- `copyAttribute` read `.resource` twice, which let a getter smuggle a non-string past the reader's counter. It now reads it once.

### Reviews

- First Opus review (safety): no breakout found. Findings fixed: the repair guard matched the neutral value, a long style string threw, the rewriter and verifier disagreed on a loader after `}`, a handle name was not counted by the reader, and the double read above.
- Second, independent Opus review: the attack tests could not see a rewriter regression behind the serializer's check, an escaped overflow threw, the guard matched the text `base64,`, and the refactor renamed two sheet loss details. All fixed with tests.
- Readability review by a fresh reader (the diff and the skill only): its findings were fixed in a separate commit. Not taken: a shared guard for the three attribute forms and a type split.
- Writing review: a fresh reader reviewed this record and the README section; the fixes are in.

### Still open

- The Chrome end-to-end tests of `style` attributes come in the second pull request.
- Questions for the owner are in the pull request.
- No changeset (D23).
- `make ci`: see the pull request. The whole core suite, the whole browser suite and `pnpm run check-code` passed locally. The Chrome tests ran one file at a time.

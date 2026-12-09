# B15c: Read form and dialog state from a live page

> **Decided 2026-12-05 (D68).** The owner chose 'Unsupported on the page route (Recommended)': `formText: true` stays `UNSUPPORTED_OPTION` in a page, so `unsupportedInPage` keeps refusing it. The walker still reads typed text when its options ask for it, because the Chrome route passes `formText` to the injected walker. The tests that need typed text call the walker (or the injected script) with the option, not `snapshot`.

| Field | Value |
|---|---|
| ID | `B15c` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.3, 5.6, 7.2 and 9.2 (row 11 onward, forms); decision D27 |
| Depends on | B10, B15b |
| ADRs | None |
| Branch | `feat/b15c-walk-form-state` |
| PR title | `feat(browser): read checked, selected, typed and open state from a page` |
| Size | M planned (about 200 lines of source, 400 of tests); expect L |
| PR | — |

## Goal

Make the walker read what a reader sees in a form: checked boxes and radios, selected options, open dialogs and `details`, and typed text when `formText` is true. It never reads a secret. A new `forms` fixture with planted secrets then passes the state measure through the bundle. `unsupportedInPage` keeps refusing `formText: true` (D68); the walker reads typed text only when the Chrome route passes the option.

## Context

- Plan section 7.2: "Declared form, dialog, shadow and canvas state" must pass on every fixture. Section 5.3: `formText` default false. Section 5.6: secrets never saved.
- [B10](B10-page-walker-and-bundle.md): input values and textarea text are never recorded; `formText: true` is unsupported in a page. [B15a](../done/B15a-secret-fields-in-markup.md): the lists, exported as `isSecretField` and `isTypedText`. [B15b](B15b-write-form-state.md): the serializer side.
- [B7](../done/B7-state-and-cost-measures.md) and `packages/harness/src/state.ts`: what the measure reads. `compareState` has no option filter, and `details` is not read.
- [E2](../../research/capture-engine/hostile-round-trip.md): form clobbering (a control named `id`, `attributes`, `value` or `checked`) broke a naive read. E10's call rules apply.

## Scope

**In scope:** `walk-state.ts` for `input`, `textarea`, `select`/`option`, `dialog`, `details`; saved getters; `unsupportedInPage`; harness changes needed to score `details` and `formText: false`; the `forms` fixture.

**Out of scope:** canvas ([B16](B16-canvas-to-image.md)); the serializer ([B15b](B15b-write-form-state.md)); scroll, focus, `indeterminate`, `contenteditable` (not in the plan, not captured, no loss).

## Target files

| File | Change |
|---|---|
| `packages/browser/src/walk-state.ts` | (new) reads state through saved getters, skipping secrets |
| `packages/browser/src/getters.ts`, `walk.ts` | save `checked`, `value`, `selected`, `type`, `open`, `autocomplete`, `name` descriptors; call `walkState` in the same copy |
| `packages/browser/src/snapshot.ts` | `unsupportedInPage` keeps `formText: true` unsupported (D68); `walk` takes the option for the Chrome route's injected call, and `pack` receives it from there |
| `packages/harness/src/state.ts`, `compare.ts` | read `details:open` lines; `readLiveState` and `compareState` take `formText` and leave `value:` lines out of the reference when false |
| `packages/harness/fixtures/forms/` | (new) `page.html`, `fixture.json`, `saved.html` |
| `packages/harness/test/snapshot-forms.test.ts`, `state.test.ts` | (new, extended) |
| `packages/browser/test/unsupported.test.ts` | the `formText: true` row stays `UNSUPPORTED_OPTION` (D68); a row shows that `formText: false` is accepted |
| `docs/agents/layout.md`, `packages/browser/README.md` | document |

## What it does (proposals)

- B10 records no `value` attribute on any input. This todo restores it for `checkbox`, `radio`, `button`, `submit`, `reset` and `image`, the types that [B15a](../done/B15a-secret-fields-in-markup.md) keeps. After the elements are recorded, one `state` record per control: `checked` for `checkbox` and `radio`; `selected` per `option`; `value` for text-like inputs and `textarea` only when `formText` is true; `open` for `dialog` and `details`. All reads use saved getters.
- A control for which `isSecretField` is true is not read at all. After D184 ([B15d](../done/B15d-password-autocomplete-tokens.md)) the list includes the `autocomplete` tokens `current-password` and `new-password`, so such a field is never read either. Its value never leaves the page. The walker returns the count so the report holds `state-dropped`.
- A `select` with a secret `autocomplete` is skipped with its options.
- A dialog opened with `showModal()` matches `:modal`. It is recorded as open, and `state-dropped` names `modal dialog`, because written non-modal it renders elsewhere.
- The test passes `formText` itself, by calling the injected script with the option (D68: `snapshot` refuses `formText: true`); `fixture.json` needs no options field here.

## Steps

- [ ] Write `walk-state.ts` under E10's call rules; test E2's clobbering case first.
- [ ] Teach the harness `state.ts` the `details` line and the `formText` filter, with a deletion test each.
- [ ] Write the `forms` fixture with planted secrets (password, hidden token, `cc-number`, `one-time-code`, `current-password`, `new-password`, `meta` token, a secret `select`).
- [ ] End-to-end tests with `formText` true (through the injected script, since the page route refuses it, D68) and false (through `snapshot`), in Chrome; Firefox and WebKit offline checks (B6).
- [ ] Update docs.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `forms` fixture, `formText: true` | State score 1; planted secrets absent from the records and the file |
| Same with `formText: false` | Typed values absent; checked, selected and open state kept; the report lists `state-dropped` for what was withheld |
| `snapshot` called with `formText: true` (D68) | `UNSUPPORTED_OPTION`; nothing is read |
| Radio checked by script | Only that radio has `checked` |
| `textarea` changed by script | Text child holds the new value (`formText: true`) |
| `input type=password` with a script-set value | Not read; the planted string appears nowhere, including the records |
| A script changes a secret field's `type` to `text` after load | Judged by the live `type` and the markup `type`; the stricter wins |
| A control named `value`, `checked`, `type` or `id` | State read through saved getters; correct |
| `dialog.showModal()` | `open` recorded; `state-dropped` detail `modal dialog` |
| `details open` toggled by script | `open` recorded; the new harness line passes |
| `select` with `autocomplete="cc-exp-month"` | Not read |
| A `value` over `RECORD_LIMITS.textLength` | `INVALID_INPUT` naming the limit, from `boundsViolation` |
| `<input type=submit value="Send">` | The `value` is recorded as an attribute and survives (B10 recorded none) |

## Acceptance criteria

The `forms` fixture passes the state measure at 1 with `formText: true`, and at 1 over the lines the option allows when false. No planted secret reaches the records or the file. `make ci` passes.

## Tests

Walker rows in Chrome (at least 15) and the end-to-end file. Measures: state (`compareState`, extended), text, boxes, pixels, offline, planted-secret scan of both the records and the file. Planted fault: make the walker read a password value and show the planted-secret test fail; delete a `checked` and show the state score fail.

## Verification

```sh
node --test packages/harness/test/snapshot-forms.test.ts packages/harness/test/state.test.ts
make ci
```

## Docs to update

Plan sections 5.3 (the sentence on `formText` in a page), 5.6 and 9.2; B10's note on `formText`; `docs/agents/layout.md`; READMEs.

## Risks and open questions

- **The full `state` fixture** also holds a canvas and a shadow checkbox; it passes end to end in [B16](B16-canvas-to-image.md) after [B13](../done/B13-shadow-trees.md).
- **Modal dialogs** change layout when written non-modal; no top-layer fix is planned.
- **Late injection** reads only the state at that moment; the copy is one instant.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

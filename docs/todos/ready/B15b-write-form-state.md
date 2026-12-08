# B15b: Write form and dialog state records into the file

| Field | Value |
|---|---|
| ID | `B15b` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.6, 7.2 and 9.2 (row 11 onward, forms); decision D27 |
| Depends on | B15a |
| ADRs | None |
| Branch | `feat/b15b-write-form-state` |
| PR title | `feat(core): write checked, selected, typed and open state records` |
| Size | M planned (about 200 lines of source, 350 of tests); expect L |
| PR | — |

## Goal

Make the serializer write the `state` records it drops today. A `checked`, `selected`, `value` or `open` record becomes the matching attribute or text, with the secret and `formText` rules of [B15a](../done/B15a-secret-fields-in-markup.md) applied to state as they are to markup. The walker that produces the records is [B15c](B15c-walk-form-state.md).

## Context

- [B8](../done/B8-record-and-report-types.md): `ElementState` is `checked`, `value`, `selected`, `open` or `canvas`; `boundsViolation` does not check a `value` text (an open item this todo closes).
- [B9a](../done/B9a-serializer-documents.md): `serializeFrame` takes state records as `ignored` and notes `state-dropped` for each. [B9b](../done/B9b-serializer-shadow-and-frames.md): frames carry their own `ignored` records.
- D33: `state-dropped` counts as content (`LOSS_DROPS_CONTENT` is `true`), so a file is `partial`, until state is written. A canvas record stays dropped until [B16](B16-canvas-to-image.md), so B16, not this todo, sets it back to `false`. This todo does not touch the table.
- [B7](../done/B7-state-and-cost-measures.md): the harness state measure reads checkbox and radio lines, `value:` lines, selected options, `dialog:open` and canvas hashes. It reads no `details` element.

## Scope

**In scope:** writing `checked` (checkbox, radio), `selected` (option), `value` (text-like input; text child of `textarea`) and `open` (`dialog`, `details`); removing the markup default before writing state; the bounds check; `state-dropped` for state that cannot be written.

**Out of scope:** reading state ([B15c](B15c-walk-form-state.md)); canvas ([B16](B16-canvas-to-image.md)); the flip of `state-dropped` (B16); scroll, focus and selection ranges (not in the plan).

## Target files

| File | Change |
|---|---|
| `packages/core/src/serialize.ts`, `source.ts` | attach state records to nodes; write them; stop counting non-canvas state as ignored |
| `packages/core/src/limits.ts` | `boundsViolation` checks a `value` state against `RECORD_LIMITS.textLength` |
| `packages/core/test/serialize-state.test.ts`, `packages/harness/test/pack-state.test.ts` | (new) the core cases; the Chrome case that reads state back with `readSavedState` |
| `packages/core/src/pack.ts` | `capturedStrings` also yields state `value` text |
| `docs/agents/layout.md`, `packages/core/README.md` | document |

## What it does (proposals)

- A state record replaces the markup default. `checked` is written only on a checked checkbox or radio. `selected` is written only on selected options, and `open` only on an open `dialog` or `details`. A `value` becomes the `value` attribute of a text-like input, or the text child of a `textarea`.
- State for a secret field (`isSecretField`, B15a), or a `value` when `formText` is false, is not written and notes `state-dropped` with the element name.
- A `select` with a secret `autocomplete` keeps no `selected` attributes; the same list rule applies.
- A record on a node that cannot hold that state is dropped with `state-dropped`. A `canvas` record keeps today's behaviour until B16.

## Steps

- [ ] Add the bounds check and its test.
- [ ] Teach `source.ts` to index state by node id and `serialize.ts` to apply it after the markup rules.
- [ ] Update B9a's tests that expect every state record to be ignored.
- [ ] Write the tests below; add the `details:open` line to the harness state reader only in [B15c](B15c-walk-form-state.md).

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `checked: true` on a checkbox whose markup had no `checked` | `checked` written |
| `checked: false` on a checkbox whose markup had `checked` | The attribute is removed |
| Radio group, second `checked` | Only the second has `checked` |
| `selected` on two options of a `select multiple` | Both written |
| `value: "Ada"` on a text input, `formText: true` | `value="Ada"` |
| The same with `formText: false` | Nothing written; `state-dropped` |
| `value` on a `textarea` | Text child holds it (with the leading newline rule of B9a) |
| `value` on a password input, `formText: true` | Nothing written; `state-dropped` |
| `open: true` on `dialog` and `details` | `open` written |
| `checked` on a `div` | `state-dropped` |
| A `value` over 1 MiB | `INVALID_INPUT` naming the limit |
| State in a frame or a shadow root | Written the same way |

## Acceptance criteria

Hand-built records for a small form page (built in the test, not the `forms` fixture of [B15c](B15c-walk-form-state.md)) pack and verify in Chrome and read back the same state. Existing tests pass with their changes noted. The report notes `state-dropped` only for what was withheld, plus a canvas record.

## Tests

Core cases for each row (at least 20, Node and Bun) and one Chrome case through `pack` and the real verifier that opens the file and reads the state with the harness's `readSavedState`. Planted fault: write `checked` on every radio and show the radio row fail in the core test (a parser keeps only the last, so the Chrome readback alone would miss it).

## Verification

```sh
node --test packages/core/test/serialize-state.test.ts
make ci
```

## Docs to update

Plan sections 5.6 and 9.2; `docs/agents/layout.md`; `packages/core/README.md`.

## Risks and open questions

- **Owner:** with `formText` false, are markup `value` defaults "typed text"? Our reading: yes, as in [B15a](../done/B15a-secret-fields-in-markup.md).
- **A window of `partial`.** Until B16, any withheld secret or typed text makes the file `partial`, as D33 says.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

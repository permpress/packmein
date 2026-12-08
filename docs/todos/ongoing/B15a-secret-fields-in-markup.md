# B15a: Remove secrets from form markup

> **Decided 2026-12-05 (D56, D58, D64).** D56: the owner chose 'B17 for addresses, B15a for the rest (Recommended)', so this todo also takes `meta` csrf tokens (already below), token-like `data-*` attributes and `contenteditable` text. D58: the owner chose 'Approve as proposed (Recommended)', so the lists below stand: hidden inputs are removed whole; password, payment and one-time-code fields lose the value only; each removal reports `state-dropped`. D64: the owner chose 'Accept both (Recommended)', so removed secret fields use `state-dropped`, which counts as content under D33 until the forms todos land.

| Field | Value |
|---|---|
| ID | `B15a` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.6 and 9.2 (row 11 onward, forms); decision D27 |
| Depends on | B9a |
| ADRs | None |
| Branch | `feat/b15a-secret-fields-in-markup` |
| PR title | `feat(core): remove password, hidden, file, payment and one-time-code fields and forgery tokens from markup` |
| Size | M planned (about 200 lines of source, 350 of tests); expect L |
| PR | — |

## Goal

Make plan section 5.6's secret rule true for markup: "passwords, file inputs, hidden inputs, payment fields, one-time codes and request-forgery tokens are removed. Typed text, including text-area content, is saved only with `formText`." The serializer applies it to the records it is given, so no route can leak a secret by forgetting to. [B15b](B15b-write-form-state.md) and [B15c](B15c-walk-form-state.md) apply the same rule to state.

## Context

- Plan section 5.6: the rule, and its limit: "tests prove planted secrets are removed. Pages may hold other private data, so a logged-in capture is private."
- [B10](B10-page-walker-and-bundle.md) (proposal): the walker never records the `value` attribute of an `input` or the text of a `textarea`, and "does not yet know password, hidden, payment and one-time-code fields". The serializer today keeps a `value` attribute it is given and writes `textarea` children.
- Harness [B4c](../done/B4c-browser-scripts-secrets.md) plants secrets in files and checks they are gone. `packages/harness/src/state.ts` `namesSecret` already reads `cc-*` and `one-time-code` tokens of `autocomplete` (case-insensitive, space separated, as in `section-pay billing cc-number`).
- [B7](../done/B7-state-and-cost-measures.md): the state measure leaves out password, hidden and file values.
- D33: `state-dropped` counts as content, so the file is `partial`, until state is written ([B16](B16-canvas-to-image.md) flips it). This todo notes `state-dropped` for each removal and leaves its classification alone, so a page with a password or a prefilled field is `partial` until then.

## Scope

**In scope:** rules in `rules.ts` and their use in `serialize.ts`; input types, `autocomplete` tokens and `meta` names; token-like `data-*` attribute names and the text of `contenteditable` elements (D56); planted secrets in the harness; tests.

**Out of scope:** state ([B15b](B15b-write-form-state.md) writes it, [B15c](B15c-walk-form-state.md) reads it); real-page secret scanning (the plan says tests prove planted secrets only); secrets in inline text and API keys in markup (the plan's limit applies).

## Target files

| File | Change |
|---|---|
| `packages/core/src/rules.ts` | (tests import the lists, so knip sees them) `SECRET_INPUT_TYPES`, `SECRET_AUTOCOMPLETE`, `FORGERY_TOKEN_NAMES`, `SECRET_DATA_WORDS`, `TYPED_TEXT_INPUT_TYPES`; functions `isSecretField(element: { type, autocomplete, name })`, `isSecretDataAttribute(name)`, `isEditableText(contenteditable)` and `isTypedText(type)` |
| `packages/core/src/serialize.ts`, `pack.ts` | apply the rules to `input`, `textarea` and `meta`; `SerializeContext` gains `formText: boolean`, which `pack` passes from the options |
| `packages/core/src/index.ts` | export `isSecretField` and `isTypedText`, which [B15c](B15c-walk-form-state.md) uses in the walker (core is the one home of the lists) |
| `packages/core/test/serialize-secrets.test.ts` | (new) |
| `packages/harness/test/hostile-cases.ts`, `hostile-run.ts` | planted secrets in markup, expected absent from every released file |
| `docs/agents/layout.md`, `packages/core/README.md` | say what is removed |

## What it does (the lists are approved, D58)

- **Never kept.** The `value` of `input` types `password`, `hidden` and `file`, and of any input whose `autocomplete` has a token `one-time-code` or one starting `cc-`. A `hidden` input is removed whole, since it shows nothing. Each removal notes `state-dropped` with the element name; the loss table is not changed here.
- **Typed text.** The `value` attribute of text-like inputs (`text`, `search`, `email`, `url`, `tel`, `number`, the date and time types, `range`, `color`, and no type) and the children of `textarea` are removed unless `formText` is true. These removals follow an option.
- **Kept.** `value` of `checkbox`, `radio`, `button`, `submit`, `reset` and `image` (labels the page shows, not typed text); `option` and `button` `value`.
- **Forgery tokens.** A `meta` whose `name` is `csrf-token`, `csrf-param`, `xsrf-token`, `_csrf` or `authenticity_token` is removed. An `input` named `csrf_token`, `_csrf`, `_token`, `authenticity_token`, `__RequestVerificationToken`, `csrfmiddlewaretoken` or `xsrf_token` (case-insensitive) loses its value whatever its type. The list is ours, from common web frameworks.
- **Text areas and selects with a secret `autocomplete`:** a `textarea`'s children go, and a `select`'s options lose `selected`.
- **Token-like `data-*` attributes (D56).** A `data-*` attribute is removed when its name, split at hyphens and compared case-insensitively, holds one of `token`, `csrf`, `xsrf`, `secret`, `password`, `passwd`, `auth`, `apikey`, `credential` or `session`, or the two words `api` and `key`. Only whole words match, so `data-author` and `data-tokenizer-id` are kept. Each removal notes `state-dropped` with the attribute name, never the value. The word list is ours and needs a documentation check like the others.
- **`contenteditable` text (D56).** The text nodes of an element whose `contenteditable` is empty, `true` or `plaintext-only` (case-insensitive, trimmed), down to a descendant with `contenteditable="false"`, are typed text and are removed unless `formText` is true. The elements stay. Each removal notes `state-dropped` with the detail `contenteditable`.

## Steps

- [ ] Check the lists against framework documentation (Rails, Django, Laravel, ASP.NET, Spring), and record the sources in the PR. This is small research: do it first, and shrink the list wherever a name is not documented.
- [ ] Write the rules with the lists as data and one test per member.
- [ ] Add `formText` to the serializer context and to `pack`.
- [ ] Apply the rules in `serialize.ts` and note `state-dropped`.
- [ ] Add the `data-*` word list and the `contenteditable` rule (D56), each with a test per member and the near misses below.
- [ ] Add planted secrets to the harness and show they are absent from every released file.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `<input type=password value="s3cret">` | Element kept without `value`; `state-dropped` |
| `<input type=hidden name=authenticity_token value=x>` | Element removed; `state-dropped` |
| `<input type=file value=...>` | No `value` |
| `<input type=text autocomplete="section-pay billing CC-Number" value="4111...">` | No `value`, even with `formText: true` |
| `<input autocomplete="one-time-code" value="123456">` | No `value`, even with `formText: true` |
| `<input type=text value="Ada">`, `formText` false (default) | No `value` |
| The same with `formText: true` | `value="Ada"` kept |
| `<textarea>Dear Ada</textarea>`, default | Empty `textarea`; `state-dropped`; with `formText: true` the text is kept |
| `<textarea autocomplete="cc-number">` with `formText: true` | Empty |
| `<meta name="csrf-token" content="t0k">` | Removed |
| `<div data-token="abc" data-csrf-value="x" data-author="Ada" data-api-key="k">` (D56) | `data-token`, `data-csrf-value` and `data-api-key` removed; `data-author` kept; `state-dropped` names the three attributes |
| `<div data-TOKEN="abc">` and `<div data-x_token="abc">` | The first removed (case); the second kept (the word is `x_token`, not split at an underscore) |
| `<div contenteditable>Draft text</div>`, default (D56) | Empty `div`; `state-dropped` detail `contenteditable`; with `formText: true` the text is kept |
| `<div contenteditable="true"><b>a</b><span contenteditable="false">label</span></div>` | `a` removed; `label` kept |
| `<div contenteditable="false">Static</div>` | Unchanged |
| `<input type=checkbox value="yes">` | `value` kept |
| `<input type=TEXT>` | Judged as the browser reads it: lowercase |
| `<input type=" password">` | Not a valid type, so the browser shows a text field; treated as a password anyway (fail closed): the type is trimmed and lowercased before the check |
| `<select autocomplete="cc-exp-month">` | No `selected` attributes on its options |
| `<input autocomplete="off" type=password>` | Still no `value` |
| A secret in a frame or a shadow root | Removed the same way |

## Acceptance criteria

No planted secret string appears in any released file of the new tests, with `formText` false and true, except typed text that is not a secret when `formText` is true. The report lists what was removed. `make ci` passes.

## Tests

Core cases for every row and every list member (at least 40). Harness: planted secrets in markup through `pack` and the real verifier, and the static scan of the output for the planted strings (the B4c planted-secret check). Planted fault: remove the `cc-` rule and show the cc row fail.

## Verification

```sh
node --test packages/core/test/serialize-secrets.test.ts
make ci
```

## Docs to update

Plan section 5.6 (the names, once approved) and 9.2; `docs/agents/layout.md`; `packages/core/README.md`.

## Risks and open questions

- **Decided (D58):** the lists are approved as proposed. A hidden input is removed whole; the value only for the rest, with each removal noted as `state-dropped`.
- **Loss code: decided (D64).** Removed secrets use `state-dropped`, since D32's `-by-policy` codes cover elements and attributes the policy drops, not state. It counts as content under D33, so a page with a removed secret field is `partial` until the forms todos land.
- **Other secrets** (tokens in inline text, API keys in markup) are out; the plan's limit applies. D56 adds the token-like `data-*` attributes and `contenteditable` text, and nothing else.
- **`autocomplete` as a signal** misses fields that have none. A `type=password` never misses.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

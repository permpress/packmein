# B15a: Remove secrets from form markup

> **Follow-up 2026-12-08 (D184):** the owner added the `autocomplete` tokens `current-password` and `new-password` to the secret list. [B15d](B15d-password-autocomplete-tokens.md) builds it. D185 (question 2) is built there too; questions 3 and 4 of the Open section stay open.
>
> **Decided 2026-12-05 (D56, D58, D64).** D56: the owner chose 'B17 for addresses, B15a for the rest (Recommended)', so this todo also takes `meta` csrf tokens (already below), token-like `data-*` attributes and `contenteditable` text. D58: the owner chose 'Approve as proposed (Recommended)', so the lists below stand: hidden inputs are removed whole; password, payment and one-time-code fields lose the value only; each removal reports `state-dropped`. D64: the owner chose 'Accept both (Recommended)', so removed secret fields use `state-dropped`, which counts as content under D33 until the forms todos land.

| Field | Value |
|---|---|
| ID | `B15a` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.6 and 9.2 (row 11 onward, forms); decision D27 |
| Depends on | B9a |
| ADRs | None |
| Branch | `feat/b15a` |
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

## Implementation Record (2026-12-08)

### What was built

- `packages/core/src/rules.ts` holds the lists as data (`SECRET_INPUT_TYPES`, `SECRET_AUTOCOMPLETE`, `LABEL_INPUT_TYPES`, `FORGERY_TOKEN_NAMES`, `FORGERY_META_NAMES`, `SECRET_DATA_WORDS`) and the functions `isSecretField`, `isTypedText`, `isSecretDataAttribute`, `isEditableText` and `isEditableAfter`.
- `packages/core/src/serialize-form.ts` (new) applies them. `serialize.ts` calls it for every written element, the `body`, and the text nodes. `SerializeContext.formText` is required, and `pack` passes `options.formText === true`.
- `isSecretField` and `isTypedText` are exported from `index.ts` for B15c.
- Each removal is noted as `state-dropped`, named by element (`input`, `meta`, `textarea`, `option`), by `data-*` attribute name, or `contenteditable`. Values are never named.
- Tests: `serialize-secrets.test.ts` (32 cases, a case per list member), `pack-secrets.test.ts` (3), and the harness topic `form secrets` (two hostile cases with `formText` off and on, checked by the real verifier and the byte scan). The planted fault (the `cc-` rule disabled) fails four core tests.
- The injected bundle was regenerated in its own commits, because core code is part of it.

### Documentation check of the lists (step 1)

Checked on 2026-12-08 against: Spring Security CSRF reference (`_csrf` field and meta), Laravel 12 CSRF page (`_token`, `csrf-token` meta), Django CSRF how-to (`csrfmiddlewaretoken`), Rails `csrf_meta_tags` (`csrf-param`, `csrf-token`), ASP.NET Core anti-forgery page (`__RequestVerificationToken`), Flask-WTF configuration (`csrf_token`) and Tornado security guide (`_xsrf`). The Rails `authenticity_token` field name comes from Rails' default `request_forgery_protection_token`, which the API page does not state.

### Deviations

1. The lists shrank where no documentation names the entry: the input names lose `xsrf_token` (Tornado's field is `_xsrf`, added), and the `meta` list loses `xsrf-token` and `authenticity_token`. No framework page documents them as meta names.
2. `TYPED_TEXT_INPUT_TYPES` is replaced by `LABEL_INPUT_TYPES`: a browser reads any unknown `type` as a text field, so typed text is every type that is not a label type and not secret. This fails closed.
3. Typed `value` removals and editable text are noted as `state-dropped` too (the todo's rows named it for secrets and the `textarea`), so a page with a prefilled text field is `partial` until B15b and B16 land.
4. An empty `value=""` and whitespace-only text are removed without a note.
5. The type, `autocomplete`, `name` and `contenteditable` are read from the first attribute of that name, as a parser does. `contenteditable` on `html` makes the body editable even though the file drops the attribute. `contenteditable` is trimmed when it turns editing on and not when it turns it off.
6. Existing tests that expected textarea text by default now pass `formText: true` (`typedTextContext` in `helpers.ts`), and two hostile cases that prove escaping of textarea text set the option.

### Open

Question 1 was answered on 2026-12-08 (D184, relayed; the option label was not recorded). [B15d](B15d-password-autocomplete-tokens.md) builds it. Question 2 was answered the same day (D185). Questions 3 and 4 are OPEN owner questions; nobody has decided them.

1. **`current-password` and `new-password`.** ANSWERED (D184): both count as secret.
2. **ANSWERED (D185, 2026-12-08, relayed; the option label was not recorded): `data-*` attribute names in notes.** A removal note named the `data-*` attribute, and a page controls that name (40 characters at most). Now a note names it only as `data-*`. [B15d](B15d-password-autocomplete-tokens.md) builds it.
3. **OPEN: confirm the shrunken lists.** Deviation 1 removed `xsrf_token` from the input names and `xsrf-token` and `authenticity_token` from the `meta` names, because no framework page documents them, and added `_xsrf`. D58 approved the lists as proposed; does the owner confirm the smaller lists?
4. **OPEN: `state-dropped` for `formText: false`.** Typed `value` removals and editable text are noted as `state-dropped` (deviation 3), which counts as content, so a page with a prefilled text field is `partial` until B15b and B16 land. D33 said the case with `formText` off needs no note. Should that removal be an informational loss instead?

Real-page secrets, inline text and API keys stay out, as the plan says.

### Scorecard, state fixture (script `scorecard.mjs`), before and after

The rows are identical on all three routes. The walker records no input value and no textarea text, so the serializer has nothing to remove: hand text 1/1/1, state 1, size 0.7681 (FAIL, as before); page and chrome status `complete`, losses `element-dropped-by-policy`, text 1/1/1, pixels 0.9898 (FAIL) and state 0.2 (FAIL), output 1,385 bytes, as before. The state fixture manifest needed no change.

### Reviews

- Opus round one (core source): trimmed `contenteditable=" false"` kept typed text, `contenteditable` on `html` was ignored, an empty `value` made a page `partial`, and a padded input name escaped. All four are fixed with tests. It also suggested `current-password` and `new-password` (owner question 1).
- Opus round two (independent): the `selectedcontent` mirror of a secret select kept the choice; the password test passed with the rule removed; list loops could not catch a deleted member; the fuzzer wrote no textarea text; the harness planted nothing in a frame or a shadow root. All fixed (the fuzzer now runs with `formText: true`). Accepted: a removed `data-*` attribute is named in the report, as the todo asks, so a page can put text in that name (owner question 2).
- Readability review (fresh subagent, diff and skill only): side-effecting name `dropsText`, a doubled call, and a few names; fixed in a separate commit.
- Writing review (fresh subagent, prose diff only): README paragraph split into a list, plan 5.6 and D33 contradictions fixed. The Implementation Record itself is a self-review.

### Verification

`pnpm run check-code` passes. Core 1,150, browser 110, cdp 312 and node 214 tests pass locally. `hostile-topics-1` and `-3` pass in Chrome. CI on GitHub is the gate for the rest.

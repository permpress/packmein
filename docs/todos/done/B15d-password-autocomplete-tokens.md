# B15d: Count `current-password` and `new-password` as secret

> **Decided 2026-12-08 (D184).** The owner answered question 1 of the [B15a record](../done/B15a-secret-fields-in-markup.md): the `autocomplete` tokens `current-password` and `new-password` count as secret. The option label was not recorded. Questions 3 and 4 of that record stay open; this todo does not decide them.

> **Scope added 2026-12-08.** The owner then answered B15a question 2 (D185) and C6d question 1 (D186), and this todo builds both. The record below covers all three; the sections between describe D184 only.

| Field | Value |
|---|---|
| ID | `B15d` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.6 and 9.2 (Forms, follow-up); decisions D58, D184 to D186 |
| Depends on | B15a |
| ADRs | None |
| Branch | `fix/b15d-password-tokens` |
| PR title | `fix(core): treat current-password and new-password autocomplete as secret` |
| Size | S (under 200 changed lines) |
| PR | #133 |

## Goal

A text field whose `autocomplete` holds `current-password` or `new-password` loses its value, with `formText` on or off, as a password field does. Today only `one-time-code` and tokens that start with `cc-` count, so a revealed password in a `type=text` field is kept when `formText` is true.

## Context

- [B15a record](../done/B15a-secret-fields-in-markup.md), "Open" question 1: A reviewer (Opus) suggested these two tokens; they are not in the list that D58 approved. D184 extends that list.
- `SECRET_AUTOCOMPLETE` and `isSecretField` are in `packages/core/src/rules.ts`. [B15c](B15c-walk-form-state.md) reuses `isSecretField` in the walker, so one change covers markup and state. B15c's text names the list; check that it still reads correctly.
- `packages/harness/src/state.ts` `namesSecret` reads `cc-*` and `one-time-code` for the harness's own scan. It is a second copy of the rule, so it needs the same two tokens.

## Scope

**In scope:** the two tokens in `SECRET_AUTOCOMPLETE`; the harness copy; tests; the regenerated browser bundle (own commit); docs.

**Out of scope:** the other open questions of the B15a record (3 and 4); other `autocomplete` tokens such as `username`.

## Target files

| File | Change |
|---|---|
| `packages/core/src/rules.ts` | add `current-password` and `new-password` to `SECRET_AUTOCOMPLETE` |
| `packages/core/test/serialize-secrets.test.ts` | a row per token, with `formText` off and on; the existing test that checks every `SECRET_AUTOCOMPLETE` member picks up both tokens |
| `packages/harness/src/state.ts` | `namesSecret` reads the same tokens |
| `packages/harness/test/hostile-cases.ts` | one planted value under each token |
| `packages/browser/src/generated/injected.ts` | regenerated, own commit |
| `packages/core/README.md`, `docs/agents/layout.md` | the list, if they name it |

## Steps

- [x] Add the tokens and the tests. Show with a planted fault (remove the two tokens) that the new rows fail.
- [x] Update `namesSecret` in the harness and a planted case.
- [x] Regenerate the injected bundle in its own commit, because core code is part of it: run `pnpm --filter @packmein/browser bundle` (see `docs/agents/commands.md`).
- [x] Update the docs that name the list.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `<input type=text autocomplete="current-password" value="hunter2">`, `formText` true | No `value`; `state-dropped` |
| The same with `new-password` | The same |
| `autocomplete="section-login CURRENT-PASSWORD"` | The same (case-insensitive, space separated) |
| `<textarea autocomplete="new-password">` with `formText` true | Empty; `state-dropped` |
| `<input type=text autocomplete="new-password" value="x">`, `formText` false | No `value`, as for any text field |
| `autocomplete="username"` and `autocomplete="off"` on a text field, `formText` true | Value kept |

## Acceptance criteria

No planted value under either token appears in a released file, with `formText` false and true. `make ci` passes.

## Tests

The rows above in `serialize-secrets.test.ts` and one planted case in the harness's form-secrets topic.

## Verification

```sh
node --test packages/core/test/serialize-secrets.test.ts
pnpm --filter @packmein/browser bundle
make check
make test
```

## Docs to update

`packages/core/README.md`; `docs/agents/layout.md`; the B15a record's Open section (mark question 1 as built).

## Risks and open questions

- A site may label a plain text field `new-password` by mistake and lose its saved value. D184 chose the safe side: a mislabelled field loses its value rather than leaking a password.
- Questions 3 and 4 of the B15a record are not decided here.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green (partly run locally; the GitHub checks cover the rest, see Checks)
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-08)

### What was built

- D184: `SECRET_AUTOCOMPLETE` in `packages/core/src/rules.ts` now holds `current-password` and `new-password`, and the harness's `namesSecret` reads the same tokens. A text field or text area with either token loses its value, also with `formText` on.
- D185: a `state-dropped` note names a removed `data-*` attribute only as `data-*`, on ordinary elements and on `iframe`. `html` and `head` drop every attribute outside their short allowed list by policy. On those two elements the loss stays `attribute-dropped-by-policy`, with a token-like name written as `data-*`.
- D186: `knownContentSize` in `packages/cdp/src/fallbacks.ts` counts a size of 0 as unknown, so a revalidated 304 image goes to the network read.
- Tests cover each: unit rows in core and cdp, planted values in the hostile "form secrets" topic, and the harness's state and byte-fallback Chrome files.

### Deviations

- One agent started this work and was stopped; a second finished it.
- D185 and D186 added target files: the serializer, `packages/cdp`, its README, and the C6d record.
- The harness's `namesSecret` now splits `autocomplete` on ASCII whitespace, as core does.

### Reviews

- Opus round one, run by the first agent: its report was not kept. We infer its findings from the fixes it left uncommitted: the `iframe` loss named the attribute, the harness split on other spaces, and tests missed `formText` on.
- Opus round two (independent): the second agent had first noted `html` and `head` attributes as `state-dropped`, which made a file `partial` for a drop that policy requires. Fixed. It also found the narrow reach of D185 (question 1 below), a stale plan sentence and two test gaps, all addressed.
- Readability review: its findings are in a separate refactor commit.

### Open

1. D185 covers the removal of token-like `data-*` names. A page can still put up to 40 characters in the report through other attribute names. Should the report mask those too?
2. Questions 3 and 4 of the [B15a record](B15a-secret-fields-in-markup.md) stay open.

### Checks

`pnpm run check-code` passes. The core (1,199), browser (132), cdp (317) and node (217) suites pass. In Chrome, `cdp-bytes-fallback`, `state`, `hostile-topics-3` and `hostile` pass, each run alone. Planted faults fail the new rows: removing the two tokens fails three tests, and removing the `iframe` fix fails its test. `make ci` did not run locally; the GitHub checks are the gate.

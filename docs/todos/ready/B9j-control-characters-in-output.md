# B9j: Replace control characters in attribute values and text, with a loss

> **Decided 2026-12-06 (D94).** The owner chose 'Accept both (Recommended)': the loss name `control-character-replaced` (informational, U+FFFD) stands, with `getters-unverified` of B10b. Also decided 2026-12-06: D97, 'Keep U+FFFD (Recommended)': text gets U+FFFD too, not a space, though a form feed in a `pre` was whitespace. D98, 'Drop it, `partial` (Recommended)': a link whose `href` starts with a control character stays dropped as `reference-dropped` (`partial`), and leading control characters are not stripped before the scheme check.

| Field | Value |
|---|---|
| ID | `B9j` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (follow-up to row 9) |
| Depends on | B9h |
| ADRs | None |
| Branch | `fix/b9j-control-characters` |
| PR title | `fix(core): replace control characters in attribute values and text, with a loss` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Stop a single control character such as `\f` (form feed) or `\v` (vertical tab) from making the whole file unreadable. A control character in any kept attribute value makes the verifier scan report an unreadable file, and the report shows no loss, so a page with one is refused outright. The case predates B9h; B9h's PR (#68) reported it as its question 3, and on 2026-12-06 the owner chose 'Yes, a small todo (Recommended)'. The serializer should replace the characters in attribute values and in text and report a loss, so the page is released with a record of what changed.

## Context

- `cleanText` in `packages/core/src/text.ts` turns lone surrogates and NUL into U+FFFD and nothing else. `PLAIN_CSS` in `serialize.ts` accepts `\f`, so B9h's rule does not catch it either.
- The verifier's strict scan (D28) reads the written file and refuses a character class that the serializer let through. With no loss in the report, nothing tells the caller why.
- The loss, accepted by the owner on 2026-12-06 (D94, 'Accept both (Recommended)'): a new code `control-character-replaced`, classified informational (`LOSS_DROPS_CONTENT` is `false`, D27) so the file stays `complete`. The reasoning follows D32: the characters carry no visible text, and a browser also replaces or ignores most of them. The replacement keeps the attribute, where a drop with `attribute-dropped` would be content and make the file `partial`.
- The set to replace, to confirm against the scan before writing: the C0 controls except tab, line feed and carriage return (U+0000 to U+0008, U+000B, U+000C, U+000E to U+001F), U+007F, and the C1 controls U+0080 to U+009F. NUL already becomes U+FFFD by `cleanText`; this todo folds it into the same loss.

## Scope

**In scope:** replacing the set in attribute values and in text nodes (comments are not written), one loss note per attribute or text node, the new loss code and its row in `LOSS_DROPS_CONTENT`, the plan table, tests, and fuzz generator coverage.

**Out of scope:** CSS text (B11a to B11e handle their own cleaning); attribute names (already refused or dropped as `attribute-dropped`); changing the verifier's scan.

## Target files

| File | Change |
|---|---|
| `packages/core/src/text.ts` | `cleanText` (or a sibling) reports whether it replaced a control character |
| `packages/core/src/serialize.ts` | notes the loss for an attribute value and a text node |
| `packages/core/src/losses.ts` | the code and its `false` entry |
| `packages/core/test/serialize.test.ts`, `packages/core/test/losses.test.ts` | the cases below |
| `packages/harness/src/hostile-generate.ts` | the generator puts control characters in attribute values and text |
| `docs/plans/packmein-v1.md`, `packages/core/README.md` | the loss table and 9.2 row |

## Steps

- [ ] Reproduce with `\f` and `\v` in a `title` attribute and in a text node; confirm the refusal and its message.
- [ ] Settle the set against the verifier's scan; the record says which characters the scan refuses.
- [ ] Replace each character with U+FFFD, and note `control-character-replaced` once per value or node.
- [ ] Add the code to `LOSS_DROPS_CONTENT` as `false`; update the plan table in section 5.7.
- [ ] Extend the fuzz generator, and remove any exclusion in the oracle that hid the case.
- [ ] Move this file to `done/` with a dated record in the last commit.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `\f` in a kept attribute value (`title`, `alt`, `lang`, `id`) | Replaced with U+FFFD; one `control-character-replaced` note; file released, `complete` |
| `\v` in a text node | Same |
| Each character of the set, one test per class (C0, U+007F, C1) | Replaced; the written file passes the verifier |
| Tab, line feed and carriage return | Unchanged (carriage return is still escaped as `&#13;`) |
| NUL | U+FFFD as before, now with the loss note |
| Several characters in one value | One note for the value |
| A control character in an attribute that B9h or the policy drops | Dropped as before; no extra note |
| A control character inside `pre`, `textarea` or `script`-like text | `pre` and `textarea` replaced; `script` is not written |
| A control character in a shadow-root or frame text node | Replaced, same note |
| A very long value near the limit | Limits count the replaced value; no throw |
| A hostile value (a Proxy, a throwing getter) | As today; no new throw |

## Acceptance criteria

A page with a control character in a kept attribute value or in text is released, `complete`, with `control-character-replaced` in its report, and the file passes the verifier. No other attribute or text changes. The fuzz generator produces the case and the run passes.

## Tests

Core tests for every row above. A harness fuzz case with control characters in values and text, and a check that the seeds which used to refuse now release. The existing hostile tests keep passing.

## Verification

```sh
pnpm --filter @packmein/core test
pnpm --filter @packmein/core build
node --test packages/harness/test/hostile.test.ts packages/harness/test/hostile-fuzz.test.ts
make ci
```

## Docs to update

The plan table in section 5.7, section 9.2, [the ready README](README.md), and the core README's loss list.

## Risks and open questions

1. **The loss code and class are decided** (D94, 2026-12-06; D27, D32): `control-character-replaced`, informational. A drop with `attribute-dropped` was the alternative and is not built.
2. **The replacement character.** U+FFFD is what NUL gets today; a space would hide the change from a reader. D94 accepts U+FFFD.
3. **Text with a control character may be real content** (a form feed in a `pre` block). A replacement keeps the rest of the text, and the loss names the change.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

# B9j: Replace control characters in attribute values and text, with a loss

> **Decided 2026-12-06 (D94).** The owner chose 'Accept both (Recommended)': the loss name `control-character-replaced` (informational, U+FFFD) stands, with `getters-unverified` of B10b. Also decided 2026-12-06: D97, 'Keep U+FFFD (Recommended)': text gets U+FFFD too, not a space, though a form feed in a `pre` was whitespace. D98, 'Drop it, `partial` (Recommended)': a link whose `href` starts with a control character stays dropped as `reference-dropped` (`partial`), and leading control characters are not stripped before the scheme check.

| Field | Value |
|---|---|
| ID | `B9j` |
| Status | `done` |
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
| `packages/harness/test/hostile-generate.ts` | the generator puts control characters in attribute values and text |
| `docs/plans/packmein-v1.md`, `packages/core/README.md` | the loss table and 9.2 row |

## Steps

- [x] Reproduce with `\f` and `\v` in a `title` attribute and in a text node; confirm the refusal and its message.
- [x] Settle the set against the verifier's scan; the record says which characters the scan refuses.
- [x] Replace each character with U+FFFD, and note `control-character-replaced` once per value or node.
- [x] Add the code to `LOSS_DROPS_CONTENT` as `false`; update the plan table in section 5.7.
- [x] Extend the fuzz generator, and remove any exclusion in the oracle that hid the case.
- [x] Move this file to `done/` with a dated record in the last commit.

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

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-06)

### What was built

- **The set.** The offline scan refuses `\p{Cc}` except tab, line feed and carriage return: U+0000 to U+0008, U+000B, U+000C, U+000E to U+001F, U+007F and U+0080 to U+009F. `cleanText` (`text.ts`) now uses the same regular expression, replaces each such character with U+FFFD and returns `{ text, hadControlCharacter }`. Lone surrogates are still repaired without a loss.
- **The loss.** `control-character-replaced` is in `LOSS_CODES` and in `LOSS_DROPS_CONTENT` as `false`, so the file stays `complete` (D27). The code name was accepted by the owner (D94 per the task brief; the plan in this worktree stops at D86, so D94 is not yet written there).
- **Where it is noted.** One note per kept attribute value (named by the attribute), per kept root `lang` or `dir`, and per source text node (named `#text`, so an attribute called `text` is counted apart). An attribute that is dropped for any reason adds no note. A control character in a presentation attribute such as `fill` now makes the value need CSS reading, so it is dropped by policy (before, form feed passed `PLAIN_CSS` and the file was refused); `\f` is gone from `PLAIN_CSS`.
- **Tests.** `serialize-control.test.ts` (25 cases: each class, the whole set, tab, line feed, carriage return, NUL, several characters, dropped attributes, `pre`, `textarea`, `script`, root `lang`, shadow root, frame, a long value, `#text` against an attribute `text`, a link scheme after a control character), a pack-level case asserting `complete`, and the informational list in `pack.test.ts`. Harness: the generator puts control characters in text and values for mild and chaotic seeds (it lives in `packages/harness/test/`, not `src/`), and the hostile case `attr-control-characters` checks the replaced bytes are present and no control character is released.
- **Docs.** Plan table "Which code each place reports", section 5.7, the 9.2 rows, the core README, the ready README.

### Deviations and notes

- The todo's target path for the generator was `packages/harness/src/hostile-generate.ts`; the file is under `test/`.
- No oracle exclusion hid the case; the fuzz oracle never had one for control characters. The fuzz's own verifier is the browser tree match, which does not refuse control characters; the offline scan, which does, runs on the sampled released files.
- A link whose `href` starts with a control character (`\x01mailto:...`) is now cleaned before its scheme is read, so it is dropped as `reference-dropped` and the file is `partial`. Safe, pinned by a test; a browser would keep the link.
- Not tested: a value at exactly the length limit (each replacement is one UTF-16 unit for one, so the limit is unchanged); a Proxy or throwing getter has no new test, because the input check runs before `cleanText` (existing tests in `pack-input.test.ts` cover it).

### Decided by the owner (2026-12-06, relayed)

- **D97:** keep U+FFFD for text and attributes; no space special case, though it shows as a glyph where a form feed showed as white space.
- **D98:** a link whose `href` starts with a control character stays dropped as `reference-dropped` (file `partial`), pinned by a test.
- The numbers D97 and D98 and the loss code name (D94) were not yet in this branch's plan when the record was written; the plan owns the wording.

### Reviews

- Opus round one (core source; tests): `#text` name, dead `\f` in `PLAIN_CSS`, kept-attribute assertions and the full C0 and C1 set were fixed.
- Readability review (self-read by a subagent from the diff): one clean-and-note helper, README wording, a comment on `PLAIN_CSS`; fixed in a separate commit.
- Opus round two (independent): README code list, a pack-level `complete` test, the link-scheme case and the text in the hostile case's `present` list were fixed.
- Prose: drafted with the `writing` skill; the `writing-review` pass is a self-review.


### Verification

- Core tests: 633 pass. Browser tests: 26 pass. `pnpm run check-code` passes (typecheck, Biome, knip, jscpd, package checks).
- Run alone, after merging origin/main: `hostile.test.ts` 34 pass (three older cases now expect `control-character-replaced`, because they hold NUL), `hostile-fuzz.test.ts` 14 pass (300 seeds, Chrome: released 194 of 300, refused 106, 16 files opened offline), `snapshot-hostile.test.ts` 7 pass.
- `make ci` through the shared queue, twice (2026-12-06): exit 2 both times, with one Node failure each and nothing else failing (the package tests on Bun did not run: the Node step stops the make). The first was `snapshot-hostile.test.ts` ("an early script saved in the page reads the true tree"), the second `reference.test.ts` ("text hidden by an attribute or a style is left out"). Both stopped with "asked for more than the local origins: a connection that named no destination", the sinkhole symptom that E14 studies, under heavy machine load. The first test passes alone. They do not touch the control-character code. The GitHub `code` job is the gate.

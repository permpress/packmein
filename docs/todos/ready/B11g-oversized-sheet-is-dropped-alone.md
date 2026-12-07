# B11g: A stylesheet that grows past the limit after escaping is dropped alone

> **Decided 2026-12-07 (D164).** The owner decided that such a sheet is dropped with `style-dropped` and the pack goes on. This changes the output limit of B11a, and D44 for the case of a sheet that is small until it is rewritten.

| Field | Value |
|---|---|
| ID | `B11g` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (row 11 onward, styles); decisions D44, D164 |
| Depends on | B11a, B11b |
| ADRs | None |
| Branch | `fix/b11g-oversized-sheet-dropped-alone` |
| PR title | `fix(core): drop a stylesheet that grows past the limit when rewritten` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

A sheet can fit `RECORD_LIMITS.textLength` (1 MiB) as the page wrote it and pass it once the rewriter escapes it: each `<` becomes four to eight characters, and each unresolved `url()` becomes the neutral value. Today that makes `pack` throw `INVALID_INPUT` and ends the whole capture. Make that one sheet a loss instead: the serializer leaves out its `style` element, notes `style-dropped`, and writes the rest of the page.

## Context

- [B11a](../done/B11a-css-reference-rewriter.md), "Still open", D44: the rewriter refuses a sheet whose output passes `RECORD_LIMITS.textLength`. The owner accepted that refusal for now.
- [B11b](../done/B11b-serializer-writes-stylesheets.md), "Still open": it asked whether to drop the one sheet instead. D164 says yes.
- `packages/core/src/css-output.ts` (the builder refuses at its limit, line 29) and `packages/core/src/css.ts` (the input check near line 512).
- `packages/core/src/sheets.ts`: where each record becomes a `style` element and its other drops are noted as `style-dropped`.
- D63: `style-dropped` stays informational, so a page that loses a whole stylesheet stays `complete`. This todo follows D63 on purpose. The loss detail must say that rules were left out.

## Scope

**In scope:** the rewriter reports "output too long" in a way its callers can tell from a malformed input; `sheets.ts` turns that one answer into a dropped sheet with `style-dropped`; tests; the README rule.

**Out of scope:** a sheet that is over the limit as the page wrote it (it stays refused by the record limit before the rewriter runs); the neutral value defined twice in `css.ts` and `css-output.ts` (a B11b open item, left alone); the walker's record bounds (B11d).

## Target files

| File | Change |
|---|---|
| `packages/core/src/css-output.ts` | the builder signals "output over the limit" with a result or error that is not `INVALID_INPUT` |
| `packages/core/src/css.ts` | pass the signal through `rewriteCss` and `rewriteSegments`; document it |
| `packages/core/src/sheets.ts` | on that signal, leave the sheet out and note `style-dropped` with a detail that names the cause |
| `packages/core/test/css.test.ts`, `packages/core/test/serialize-style.test.ts`, `packages/core/test/pack-style.test.ts` | the cases below |
| `packages/core/README.md` | the rule and the loss detail |

## Steps

- [ ] Check the dependencies: `ls docs/todos/done/B11a-*.md docs/todos/done/B11b-*.md` lists both files, and `git log origin/main --oneline -- packages/core/src/sheets.ts` shows B11b's commit.
- [ ] Change the builder so that going over the limit is a typed answer, not a thrown `INVALID_INPUT`. Keep `INVALID_INPUT` for every other refusal in the rewriter (a handle inside a string, for example).
- [ ] In `sheets.ts`, drop only the record that gave the answer, count it as `style-dropped` once, and keep the order of the other sheets.
- [ ] Check that a handle the dropped sheet held does not stay in the output as a resource that nothing references (the packer's rule for unused resources applies; test it).
- [ ] Write the cases below.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A sheet of 300,000 `<` characters in comments inside rules (small as written, over 1 MiB escaped) | The sheet is dropped; `style-dropped` is noted once; the pack succeeds |
| The same sheet next to a small sheet in one document | Only the large sheet is dropped; the small sheet is written |
| A sheet that grows to exactly the limit | Kept |
| A sheet one code unit over the limit after the rewrite | Dropped |
| A sheet over the limit as written | Refused as before |
| An oversized sheet in a shadow tree, in a frame and as an adopted sheet | Dropped in each place; the other records of that place survive |
| The dropped sheet held a resource handle | The report shows no embedded resource for it, and the file passes verification |
| Page with only this drop | `complete` (D63) |

## Acceptance criteria

`pack` returns a file for every case above. No code path throws `INVALID_INPUT` for output length. The loss detail says that the sheet was left out because it grew past the limit when rewritten.

## Tests

Core unit tests for the rewriter's answer (at least 4), serializer and pack tests for the rows (at least 6). Planted fault: make the builder throw `INVALID_INPUT` again; the first row must fail.

## Verification

```sh
pnpm --filter @packmein/core exec node --test test/css.test.ts test/serialize-style.test.ts test/pack-style.test.ts
make check
make test
```

## Docs to update

`packages/core/README.md`; plan section 4 note for D44; the "Still open" lines of B11a and B11b point here.

## Risks and open questions

- A caller outside core may depend on the thrown `INVALID_INPUT`. `rewriteCss` is exported; check `packages/core/src/index.ts` and say in the README if its contract changes. Core has no changeset yet (D23).

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

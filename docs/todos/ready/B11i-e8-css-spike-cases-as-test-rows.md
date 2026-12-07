# B11i: The original E8 CSS spike cases become test rows

| Field | Value |
|---|---|
| ID | `B11i` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (row 11 onward, styles) |
| Depends on | B11c |
| ADRs | None |
| Branch | `test/b11i-e8-css-cases` |
| PR title | `test(core): check in the 14 CSS cases of the E8 spike` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

[B11c](../done/B11c-verifier-checks-css.md) rebuilt 14 CSS cases from the description in `skeleton-verification.md`, because it did not know where the spike's cases were. They are on the remote branch `origin/spike/e8-skeleton-verification`, in `spikes/skeleton-verification/run-css.mjs`. Check in the spike's own 14 cases as test rows, so that the tests hold what E8 ran and not a reading of it.

## Context

- [E8 results](../../research/capture-engine/skeleton-verification.md), section "The CSS cases show the anchor needs rules per context": 14 cases, each run with the style element allowed.
- `spikes/skeleton-verification/run-css.mjs` on `origin/spike/e8-skeleton-verification`: the array `cases` holds the 14 cases. They cover `@font-face` in three quote forms; a background `url()`; two `@import` rows (a font-labelled address that holds CSS, and `text/css`); `image-set`; a token in a comment; page text that closes the `style` element; page text that opens a string and a comment; a `style` in a child frame; a relative `url()`; and a token moved to `url("TOKEN")` or to `@import "TOKEN"`.
- B11c's record, "Deviations": its 14 rows are its own reading. Keep them; this todo adds the originals next to them and says in a comment which row came from which.
- AGENTS.md rule on spikes: a spike branch is never merged. Read it for the cases; copy no code beyond the case data.

## Scope

**In scope:** a table of the 14 spike cases as data in a core test file, run through `cssViolation` and the tree match; the same pages loaded in Chrome through `verify-css-browser.test.ts`; a note naming the spike commit.

**Out of scope:** the spike's serializer, packer and oracle; Firefox and WebKit runs of the cases (the offline engine tests cover those pages already); new attack classes.

## Target files

| File | Change |
|---|---|
| `packages/core/test/match-css-e8.test.ts` | (new) 14 rows: the style text each case produced, the verdict E8 recorded, and the verdict now |
| `packages/harness/test/verify-css-browser.test.ts` | the rows that E8 released run in Chrome and open offline with no finding |
| `docs/research/capture-engine/skeleton-verification.md` | one sentence under the CSS section: where the cases are checked in |

## Steps

- [ ] Check the dependency: `ls docs/todos/done/B11c-*.md` lists the file, and `git cat-file -e origin/spike/e8-skeleton-verification:spikes/skeleton-verification/run-css.mjs` succeeds. If the branch is gone, stop and say so in the pull request.
- [ ] Read the spike's `cases` array with `git show origin/spike/e8-skeleton-verification:spikes/skeleton-verification/run-css.mjs`. For each case write the style text that the preview serializer produced. The token is replaced by B11a's neutral value (`url("data:image/png;base64,iVBORw0KGgo=")`) where the case used a token in a quoted address.
- [ ] Give each row a name that matches the spike's name, so a reader can find it.
- [ ] Expected verdicts: E8 recorded which cases the drafted scan released and which the strict scan rejected. Use the strict result now: the check must refuse the `@import` rows, the relative `url()`, the token moved to `@import`, and the token outside `url()`; it must accept the rows that B11a's output form allows. Where today's verdict differs from E8's, write the reason in the row.
- [ ] Run the accepted rows in Chrome in `verify-css-browser.test.ts`.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| All 14 cases | One row each; none skipped; the count is asserted so a missing row fails |
| `@import` of a `text/css` address | Refused |
| A relative `url()` with no token | Refused |
| The token moved to `url("TOKEN")` or `@import "TOKEN"` | Refused |
| Single-quoted and unquoted `@font-face` `url()` | The verdict of the check today, with the reason written in the row |

## Acceptance criteria

The 14 spike cases are rows in the repository, each with a verdict and a reason. The test fails if a row is removed.

## Tests

14 rows in core, at least 6 in Chrome. Planted fault: remove the `@import` rule from `cssViolation`; the `@import` rows fail.

## Verification

```sh
pnpm --filter @packmein/core exec node --test test/match-css-e8.test.ts
make check
make test
```

## Docs to update

The E8 results page (one sentence); B11c's record, "Deviations", gets a pointer here.

## Risks and open questions

- The spike's case text lives in JavaScript helpers (`withStyle`, `url`). The style text is rebuilt by reading them, so one case may differ by a character from what E8 ran. Say so in the test file if you could not confirm a case.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

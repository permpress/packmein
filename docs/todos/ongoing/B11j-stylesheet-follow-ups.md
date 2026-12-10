# B11j: Report an unapplied stylesheet as informational; close seven B11d items

> **Decided 2026-12-08 (D179).** The owner answered the B11d question about a `link` that failed to load: it gets its own informational loss code, so the file stays `complete`. The option label was not recorded. The code name below is our proposal; the owner has not confirmed it. The other open items of the [B11d record](../done/B11d-walker-reads-stylesheets.md) were not answered and are listed here as work, not as decisions.

| Field | Value |
|---|---|
| ID | `B11j` |
| Status | `ongoing` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.7 and 9.2 (Styles, follow-up); decisions D63, D179 |
| Depends on | B11d, B12b, C5b |
| ADRs | None |
| Branch | `feat/b11j` |
| PR title | `fix(browser): report a stylesheet the browser did not apply as informational` |
| Size | M (200-400 changed lines); split the second half (items 2 to 8) into B11k if the diff passes 400 |
| PR | — |

## Goal

(1) Add the informational loss code `stylesheet-not-applied` (proposed name), report it for a `link` the browser did not apply, and stop reporting that case as `resource-unreadable`. (2 to 8) Close the seven other open items of the B11d record listed below.

## Context

- [B11d record](../done/B11d-walker-reads-stylesheets.md), "Open items" and "Deviations and decisions": `readRules` in `packages/browser/src/walk-styles.ts` reports `resource-unreadable` for every sheet whose rules throw. Chrome also throws for a CORS `link` whose request failed, and the synchronous copy cannot tell a failed `link` from an unreadable applied sheet.
- `resource-unreadable` drops content, so the file is `partial`. A sheet that the browser never applied changed nothing the reader saw. D63 keeps `style-dropped` informational for the same reason: the text and images stay.
- `packages/core/test/pack.test.ts` compares `INFORMATIONAL_LOSSES` with a literal list of codes. Add the new code to that list, to `LOSS_CODES` (`packages/core/src/report.ts`) and in `LOSS_DROPS_CONTENT` (`packages/core/src/losses.ts`, set to `false`).
- A cross-origin sheet that the browser did apply, but whose rules the page may not read, is different: its look is lost from the file. That stays `resource-unreadable`.

## Scope

**In scope:** the new code and its use; the seven items below; docs.

**Out of scope:** a sheet that grows past `textLength` after escaping (B11g); the `fonts` option (B12d); a changeset (D23); the C5d follow-ups.

## Target files

| File | Change |
|---|---|
| `packages/core/src/report.ts`, `packages/core/src/losses.ts` | add `stylesheet-not-applied`, `false` in `LOSS_DROPS_CONTENT` |
| `packages/core/test/pack.test.ts` | add the code to the informational list; one row: a report whose only loss is it is `complete` |
| `packages/browser/src/walk-styles.ts` | tell a not-applied `link` from an unreadable applied sheet in `readRules`; bound the frame `base` length; read a `<base href>` once for every address in a frame |
| `packages/browser/src/fetch-in-page.ts` | `shownAddress` without `indexOf` and `slice` from the page's realm |
| `packages/browser/src/resource-requests.ts` | handle names that cannot collide between two Chrome frames |
| `packages/browser/src/stylesheet-items.ts` | resolve a redirected sheet's relative `url()` against its final address; on the page route, fetch only the CSS addresses the sheets name |
| `packages/browser/src/hooks.ts`, the Chrome route's frame code | resolve host `captureFrame` frames through `resolveStylesheets` in code, not only in the doc comment |
| `packages/browser/test/*.test.ts`, `packages/harness/test/hostile-*.test.ts` | rows below |
| `docs/agents/layout.md`, `packages/core/README.md`, `packages/browser/README.md` | the code and the changed rules |

## Steps

- [ ] Check the dependencies: `ls docs/todos/done/B11d-*.md docs/todos/done/B12b-*.md docs/todos/done/C5b-*.md`.
- [ ] **Item 1, the new code.** Add `stylesheet-not-applied` to the three core files and the test list. Chrome route: a `link` whose address failed or was never requested in the byte fetcher's request table was not applied; use that signal. Page route: the synchronous copy gives no signal (E11), so keep `resource-unreadable` and say so in the README.
- [ ] **Item 2, redirected sheets.** `Network.responseReceived` and the page's `sheet.href` give the final address. Use it as the base of the record, so a relative `url()` resolves against it. Add a Chrome test with a sheet that redirects to another folder.
- [ ] **Item 3, handle names.** Two Chrome frames number their handles separately, so two different `data:` addresses shown alike get one handle. Give a frame's handles a frame prefix, or number them across frames in the host. Add a test with two frames and two different `data:` addresses that show alike.
- [ ] **Item 4, `shownAddress`.** Replace `indexOf` and `slice` with copies of the methods saved before the page runs, or with a character loop. Add the attack to the E10 pages: a page that replaces `String.prototype.indexOf` and `slice` before install; the shown address must not change.
- [ ] **Item 5, frame base length.** If a frame's `<base href>` is over the address limit, drop that frame and report `frame-over-limit` (D162's code, our name, unconfirmed); the pack goes on.
- [ ] **Item 6, a late `<base href>`.** A `<base href>` added after the walker read a `style` attribute leaves that attribute's address stale. Read the base before the walk and compare it at the late check, which already compares sheets and the frame base (our recommendation). Say so in the README and test it.
- [ ] **Item 7, the page route fetches every CSS address.** It has no table of what loaded. Fetch only the addresses that a rule or an `@import` names, and let the unused ones be `style-dropped` as on the Chrome route. If this needs a page-side request table, write the proposal as a note in the todo and leave the code: that is a new design.
- [ ] **Item 8, host `captureFrame` frames.** `hooks.ts` says a hook that answers with walker records must pass them through `resolveStylesheets`. Do it in code in the Chrome route's frame handling, so a host cannot forget. Add a test: a hook that returns raw walker records yields rewritten sheets.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| Chrome route: a CORS `link` whose request failed | `stylesheet-not-applied`; no `resource-unreadable`; the report is `complete` |
| A cross-origin sheet without CORS that the browser applied | Still `resource-unreadable`; `partial` |
| Page route: the same failed `link` | `resource-unreadable`, as today; the README says why |
| A sheet at `/a/x.css` that redirects to `/b/y.css` with `url(img.png)` | The address resolves against `/b/` |
| Two frames, two different `data:` addresses that show alike | Two handles |
| A page that replaced `String.prototype.indexOf` and `slice` | The shown address is unchanged |
| A frame `<base href>` over the address limit | That frame is lost with a content loss; the pack goes on |
| A `<base href>` added after a `style` attribute was read | The late check notices it and the file says so |
| A `captureFrame` hook that returns raw walker records | The sheets in the file are rewritten |

## Acceptance criteria

All rows pass. The informational list in `pack.test.ts` holds the new code, and a report with only that loss is `complete`. `make check` and `make test` pass. The Chrome files `snapshot-style`, `cdp-capture-resources` and `cdp-capture-frames` pass one at a time.

## Tests

At least 9 cases across core, browser and harness, one per row above. Planted fault: report the failed CORS `link` as `resource-unreadable` again; the first row fails.

## Verification

```sh
pnpm --filter @packmein/core exec node --test test/pack.test.ts
pnpm --filter @packmein/browser exec node --test
pnpm --filter @packmein/harness exec node --test test/snapshot-style.test.ts test/cdp-capture-resources.test.ts test/cdp-capture-frames.test.ts
make check
make test
```

## Docs to update

`packages/core/README.md` (the loss table); `packages/browser/README.md`; `docs/agents/layout.md`; the plan's loss-code list, if it names the informational codes; the B11d record's "Open items", which point here.

## Risks and open questions

- On the page route the new code cannot be told from an unreadable applied sheet. The owner may prefer that the page route say less, or that a page-side request table (item 7) also feed the new code.
- Items 2 to 8 were not discussed with the owner. They were open items in the B11d record; none changes a decision. Item 7 may need a design the owner has not seen.
- Item 5 reuses the loss code of D162 (`frame-over-limit`, our name, unconfirmed).

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Stopped here (2026-12-10)

Work stopped on the owner's instruction before it was finished. The last commit on `feat/b11j` is a work-in-progress snapshot:

- It has not been type-checked, tested or reviewed, and the agent that wrote it left no report.
- The branch has no pull request and does not contain the latest `origin/main`.
- To resume: read the diff against the Scope above, merge `origin/main`, then run `pnpm run check-code` and the tests. The loss code `stylesheet-not-applied` is a proposal the owner has not confirmed.

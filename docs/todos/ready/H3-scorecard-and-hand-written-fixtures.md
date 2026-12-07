# H3: Score every hand-written fixture on every measure, and keep the scorecard as a manual script

> **Decided 2026-12-07 (D175).** One harness todo covers three gaps found by the scorecard run and a manual script. The owner chose the recommended option; the option label was not recorded.

| Field | Value |
|---|---|
| ID | `H3` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 7.3 and 9.2 (harness follow-up); decision D175 |
| Depends on | B5g, B7, B13, B12c |
| ADRs | None |
| Branch | `test/h3-scorecard` |
| PR title | `test(harness): score all hand-written fixtures and add the scorecard script` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

A scorecard of the 12 harness fixtures on 2026-12-07 (main at 329745b) measured three routes: the hand-written `saved.html`, the page route and the Chrome route. It showed three gaps in the harness. Close them, and keep the scorecard script in the repository so that anyone can repeat the run.

## Context

- The scorecard table and notes are in the owner's scratch output; the script is a one-off. This todo turns it into a script under `scripts/`.
- `packages/harness/fixtures/`: each fixture holds `page.html`, `saved.html` (hand-written, the reference for the harness's own tests) and `fixture.json`.
- Gap 1: the live reference of `lazy` is read without scrolling, so its below-the-fold content is missing.
- Gap 2: the hand-written `lazy`, `shadow` and `state` files are not scored on all measures.
- Gap 3: `srcset` has no `saved.html`.
- A full pass takes about 45 minutes. It is not for CI.

## Scope

**In scope:** the three gaps and the script; docs.

**Out of scope:** changing any threshold; the Chrome and page routes' own defects (C6c, C5e); real pages (H1, H2).

## Target files

| File | Change |
|---|---|
| `packages/harness/fixtures/lazy/fixture.json` and its test | read the live reference after scrolling to the bottom and back |
| `packages/harness/fixtures/{lazy,shadow,state}/fixture.json` | enable every measure the other hand-written fixtures use |
| `packages/harness/fixtures/srcset/saved.html` | (new) a hand-written file that holds the chosen candidate, embedded |
| `packages/harness/test/` (the fixture tests that list `saved.html` files) | include `srcset` |
| `scripts/scorecard.mjs` | (new) run each fixture on three routes and print one table |
| `docs/agents/commands.md`, `packages/harness/README.md` | how to run it, how long it takes, why it is not in CI |

## Steps

- [ ] Check the dependencies: `ls docs/todos/done/B5g-*.md docs/todos/done/B7-*.md docs/todos/done/B13-*.md docs/todos/done/B12c-*.md`. B12c must be done: the `srcset` file follows its candidate rule. If it is not, stop and say so.
- [ ] Find where the harness reads the live reference of a fixture. Add the scroll for fixtures whose `fixture.json` asks for it, and set it for `lazy`. Reuse the harness's existing scroll helper if there is one.
- [ ] Look up which measures `lazy`, `shadow` and `state` skip and why. Turn each on. If a measure fails on the hand-written file, fix the file; do not lower a threshold. Report what you changed.
- [ ] Write `srcset/saved.html` by hand, the way `image/saved.html` is written. Check it with the harness's static scan and offline check.
- [ ] Add `scripts/scorecard.mjs`. It takes the route list and one fixture name as arguments, prints a table, and writes JSON lines to a path the caller names. Print a line that says it is slow and manual.
- [ ] Add no Makefile target under `make check`, `make test` or `make ci`, because a full pass takes about 45 minutes. A target `make scorecard` is fine if it is not part of those.
- [ ] Document it. Do not commit scorecard output: output goes into the docs only when the owner asks (D175).

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `lazy` with the scrolled reference | Its below-the-fold text is in the reference; the hand-written file scores 1 on text |
| `shadow`, `state` on all measures | Each measure runs; a failure names the measure |
| `srcset/saved.html` | Passes the static scan and the offline check in Chromium, Firefox and WebKit |
| Scorecard with an unknown fixture | A clear error naming the fixtures that exist |
| Scorecard run with no Chrome | A clear error, not a hang |
| Scorecard output | Not written inside the repository unless the caller names a path |

## Acceptance criteria

All 12 hand-written files score on every measure the harness has. `srcset` has a `saved.html`. `scripts/scorecard.mjs` runs one fixture on three routes in a few minutes and prints the table. CI is unchanged.

## Tests

The existing fixture tests cover the first three items. Add one test that the scorecard script refuses an unknown fixture. Planted fault: remove the scroll; the `lazy` row fails.

## Verification

```sh
pnpm --filter @packmein/harness exec node --test test/fixtures.test.ts
node scripts/scorecard.mjs --fixture text --routes hand,page,chrome
make check
make test
```

## Docs to update

`docs/agents/commands.md`; `packages/harness/README.md`; plan section 9.2 (harness follow-up row).

## Risks and open questions

- Scrolling the live reference of `lazy` changes what the live page shows. Other measures that read the live page for `lazy` (boxes, pixels) must read it in the same state.
- The scorecard script runs real Chrome for a long time. It must close its browsers on a timeout (see B10e).

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

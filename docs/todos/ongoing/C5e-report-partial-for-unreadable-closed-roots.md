# C5e: Report `partial` when the Chrome route cannot read a closed shadow root

> **Decided 2026-12-07 (D174).** Until C5c is built, a Chrome-route page whose closed shadow roots cannot be read must report `partial` with a content-dropping loss, not `complete`. The owner chose the recommended option; the option label was not recorded. This todo does not lift the hold on [C5c](C5c-cdp-closed-shadow-roots.md).

| Field | Value |
|---|---|
| ID | `C5e` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1 and 9.4 (C5c); decisions D59, D154, D174 |
| Depends on | C5a, C5b, B13, B13a |
| ADRs | None |
| Branch | `fix/c5e-closed-roots-report-partial` |
| PR title | `fix(cdp): report partial when a closed shadow root cannot be read` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Stop the Chrome route from calling a page `complete` when it dropped the text of a closed shadow root. A scorecard on 2026-12-07 (main at 329745b) found that `shadow-closed` on the Chrome route keeps 20% of the text and reports `complete`. The walker runs in an isolated world and cannot see a closed root, so it reports `shadowRoots: 'open-only'` and no loss. This todo adds the loss for hosts that are known to hold a closed root.

## Context

- `packages/core/src/losses.ts`: `'shadow-root-dropped': true` means content was dropped, so the file is `partial`. Its comment reads "a shadow root that the walker found but could not read". That fits once the Chrome step has found the root by another means.
- `packages/core/src/report.ts`: `shadowRoots` is `tracked` or `open-only`. D59 says a closed root written open adds no loss and the field tells the caller what was tracked. This todo adds a loss only where a closed root is known to exist and is not read.
- [B13](../done/B13-shadow-trees.md) and [B13a](../done/B13a-closed-root-fallback-and-attack-pages.md): the walker's hook and the fallback order. A host that cannot be read through the hook keeps `shadow-root-dropped`.
- [C5c](C5c-cdp-closed-shadow-roots.md): reads closed roots with the protocol. It stays on hold. This todo is the stopgap and is removed when C5c lands.
- `packages/cdp/src/driver.ts`, `walk-answer.ts`, `frames.ts`: where `shadowRoots` and the losses of a capture are combined.

## Scope

**In scope:** finding hosts of closed roots on the Chrome route without reading their content; a `shadow-root-dropped` loss per capture, naming the count of hosts and never their content; a `shadow-closed` Chrome test; the doc lines.

**Out of scope:** reading the closed roots (C5c); a new loss code; changing `shadowRoots` values; the page route.

## Target files

| File | Change |
|---|---|
| `packages/cdp/src/closed-hosts.ts` | (new) count hosts that hold a closed root, with the protocol, in each frame the capture reads |
| `packages/cdp/src/driver.ts`, `frames.ts` | add one `shadow-root-dropped` loss when the count is above 0 and the walker did not read the roots |
| `packages/cdp/test/closed-hosts.test.ts` | (new) scripted sessions |
| `packages/harness/test/cdp-capture-shadow.test.ts` | (new) `shadow-closed` and `shadow-plain` through `packTopFrame` |
| `packages/cdp/README.md`, `docs/agents/layout.md` | the stopgap and its removal with C5c |

## Steps

- [ ] Check the dependencies: `ls docs/todos/done/B13-*.md docs/todos/done/B13a-*.md docs/todos/done/C5a-*.md docs/todos/done/C5b-*.md` lists all four.
- [ ] Decide how to see a closed host. Candidate: `DOM.getDocument` with `depth: -1` and `pierce: true`, which lists shadow roots with their type. Test the candidate in Chrome first and write the result in the Implementation Record. If the protocol shows no closed root, report that and stop: no loss can then be added honestly, and the owner decides again.
- [ ] Count closed hosts per frame without reading their children. Use one command per frame, not one per host.
- [ ] Add one `shadow-root-dropped` loss with the count, when the count is above 0 and the walk did not read those roots. The loss text carries a count, never page content.
- [ ] Prove that `shadow-plain` (open roots only) gains no loss and stays `complete`.
- [ ] Check that `shadow-closed` is now `partial` and that its text score is unchanged (still low, until C5c).
- [ ] Update the README and `layout.md`; note that C5c removes this loss when it reads the roots.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| Page with only open roots | No loss; `complete` |
| Page with one closed root | One loss, count 1; `partial` |
| A closed root inside a cross-origin frame | Counted through that frame's session |
| A nested closed root inside a closed root | Counted as far as the protocol shows; the count says so in the README |
| A closed root the walker did read (a host hook answered) | No loss |
| The protocol command fails | The capture ends as for any other protocol error; no silent `complete` |
| A page with 10,000 hosts | One command per frame; the loss holds a number |

## Acceptance criteria

`shadow-closed` on the Chrome route is `partial` with `shadow-root-dropped`. `shadow-plain` and `shadow` stay `complete`. No other fixture changes.

## Tests

Scripted-session tests (at least 5, one per row above that does not need Chrome) and one Chrome file with two fixtures. Planted fault: skip the count; the `shadow-closed` row fails.

## Verification

```sh
pnpm --filter @packmein/cdp exec node --test test/closed-hosts.test.ts
pnpm --filter @packmein/harness exec node --test test/cdp-capture-shadow.test.ts
make check
make test
```

## Docs to update

`packages/cdp/README.md`; `docs/agents/layout.md`; the comment of `shadow-root-dropped` in `losses.ts` (it names the Chrome case); plan section 9.4 (C5c row).

## Risks and open questions

- If the protocol does not list closed roots the way the candidate assumes, the todo cannot meet D174 alone. Step 2 is the check; the answer goes back to the owner.
- This is a stopgap. When C5c reads the roots, the loss must go for hosts it read. C5c's Depends and steps should say so when its hold lifts.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

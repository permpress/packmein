# C5e: Report `partial` when the Chrome route cannot read a closed shadow root

> **Decided 2026-12-07 (D174).** Until C5c is built, a Chrome-route page whose closed shadow roots cannot be read must report `partial` with a content-dropping loss, not `complete`. The owner chose the recommended option; the option label was not recorded. This todo does not lift the hold on [C5c](../ready/C5c-cdp-closed-shadow-roots.md).

| Field | Value |
|---|---|
| ID | `C5e` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1 and 9.4 (C5c); decisions D59, D154, D174 |
| Depends on | C5a, C5b, B13, B13a |
| ADRs | None |
| Branch | `feat/c5e` |
| PR title | `fix(cdp): report partial when a closed shadow root cannot be read` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Stop the Chrome route from calling a page `complete` when it dropped the text of a closed shadow root. A scorecard on 2026-12-07 (main at 329745b) found that `shadow-closed` on the Chrome route keeps 20% of the text and reports `complete`. The walker runs in an isolated world and cannot see a closed root, so it reports `shadowRoots: 'open-only'` and no loss. This todo adds the loss for hosts that are known to hold a closed root.

## Context

- `packages/core/src/losses.ts`: `'shadow-root-dropped': true` means content was dropped, so the file is `partial`. Its comment reads "a shadow root that the walker found but could not read". That fits once the Chrome step has found the root by another means.
- `packages/core/src/report.ts`: `shadowRoots` is `tracked` or `open-only`. D59 says a closed root written open adds no loss and the field tells the caller what was tracked. This todo adds a loss only where a closed root is known to exist and is not read.
- [B13](B13-shadow-trees.md) and [B13a](B13a-closed-root-fallback-and-attack-pages.md): the walker's hook and the fallback order. A host that cannot be read through the hook keeps `shadow-root-dropped`.
- [C5c](../ready/C5c-cdp-closed-shadow-roots.md): reads closed roots with the protocol. It stays on hold. This todo is the stopgap and is removed when C5c lands.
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

- [x] Check the dependencies: `ls docs/todos/done/B13-*.md docs/todos/done/B13a-*.md docs/todos/done/C5a-*.md docs/todos/done/C5b-*.md` lists all four.
- [x] Decide how to see a closed host. Candidate: `DOM.getDocument` with `depth: -1` and `pierce: true`, which lists shadow roots with their type. Test the candidate in Chrome first and write the result in the Implementation Record. If the protocol shows no closed root, report that and stop: no loss can then be added honestly, and the owner decides again.
- [x] Count closed hosts per frame without reading their children. Use one command per frame, not one per host.
- [x] Add one `shadow-root-dropped` loss with the count, when the count is above 0 and the walk did not read those roots. The loss text carries a count, never page content.
- [x] Prove that `shadow-plain` (open roots only) gains no loss and stays `complete`.
- [x] Check that `shadow-closed` is now `partial` and that its text score is unchanged (still low, until C5c).
- [x] Update the README and `layout.md`; note that C5c removes this loss when it reads the roots.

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

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-07)

### The Chrome check (step 2)

`DOM.getDocument` with `depth: -1` and `pierce: true`, sent to a sealed Chrome on the `shadow-closed` fixture, lists every root with `shadowRootType`. It showed three `closed` roots under the page's own hosts and one `closed` root inside an `open` root, with their children, and no `user-agent` roots for this page. The four hosts are the four that the fixture builds, so the protocol does find closed roots and the todo could go on.

### What was built

- `packages/cdp/src/closed-hosts.ts`: `countClosedRoots` walks the answer with a stack, so a page nested 200,000 deep or with 300,000 siblings cannot overflow it. It counts `shadowRootType === 'closed'` through `children`, `shadowRoots` and `contentDocument`, and skips anything that is not an object. `countClosedHosts` sends one command to a session. `closedRootLosses` sends it to every page and frame target that is not gone and returns at most one loss.
- `closedRootLosses` returns the count loss and, when a frame's count failed, one more `shadow-root-dropped` loss that names the number of frames.
- `captureTopFrame` calls `closedRootLosses` after the child frames are read, unless the walk's `shadowRoots` is `tracked`. The loss is `shadow-root-dropped`, with the detail `shadow roots that could not be read, on N closed hosts`. It holds a number and nothing the page wrote. The wording extends the walker's own detail (D155).
- `fixture.json` of `shadow-closed` lists `shadow-root-dropped` among the Chrome route's losses.
- The attack-page case of `cdp-capture-text.test.ts` expected no loss. Each attack page makes two closed roots, so it now expects exactly this loss with 2 hosts.

### Scores on the Chrome route (scorecard, `shadow-closed`)

| | Before (2026-12-07, main at 329745b) | After |
|---|---|---|
| status | `complete` | `partial`, losses `shadow-root-dropped` and `element-dropped-by-policy` |
| text kept | 0.20 | 0.205 |
| other scores | unchanged | unchanged |

`shadow-plain` and `shadow` stay `complete` with no `shadow-root-dropped`. The `lossesMatchManifest` check of the scorecard needed the fixture's Chrome losses to name the new loss.

### Tests

- 10 scripted cases in `packages/cdp/test/closed-hosts.test.ts`: open, user-agent and closed roots, nesting, a frame of the same process, hostile and huge shapes, one command for 10,000 hosts, a count of 1 and of 3 across sessions, a gone target, a failing command and a bad answer.
- 5 Chrome cases in `packages/harness/test/cdp-capture-shadow.test.ts`: `shadow-closed` (4 hosts), `shadow-plain` and `shadow` (no loss), a closed root in a frame of another process (1 host), an open root there (no loss). Planted fault: a run against a build without the change failed the two `partial` cases.

### Deviations and open points

- The todo names `driver.ts` and `frames.ts`. Only `driver.ts` changed: the count runs once per capture over the target tree, not once per child frame read.
- A host that a future C5c reads gets no special case yet. The loss counts every closed host whenever the final `shadowRoots` is `open-only`, so C5c must lower the count or drop the loss for the hosts it reads (noted in its Context).
- The count runs on every Chrome capture today, because the Chrome route never reports `tracked`. A page whose protocol document is larger than `maxMessageChars` (96 MiB) closes the client where it was captured before. The node limit (100,000 nodes) does not rule that out when attributes are large. This is not measured: owner question 1 in the PR.
- The review found that a hung or detaching frame must not fail the capture, that the deadline must apply, and that `DOM.getDocument` leaves DOM tracking on. The second review added: a frame whose count fails gets its own loss (no silent `complete`), a frame's command is limited by `frameReadMs`, the page is found by its kind and its loss ends the capture, and a timeout after the deadline is `TIMEOUT_NO_SNAPSHOT`. The count now tolerates failing frame targets, limits each command by the time left, maps failures through `namedFailure` and sends `DOM.disable`. The loss text extends the walker's detail, which D155 fixed, with a count.
- The count also includes frames that were never shown (prerender), frames past `frameDepth` that share a process, and roots that the page made after the walk. Left as is, to be decided with C5c.
- Frames that could not be read (`frame-unreadable`) are counted too if their process holds a closed root. The loss then repeats what the other loss says.
- Tested with scripted sessions: a failing frame target, a failing page, `DOM.disable` after each count, and an abort. Not tested in Chrome: a frame that hangs or crashes while the count runs, and a page whose answer is very large or 100,000 levels deep.
- Open item (owner, 2026-12-07): the count runs on every Chrome capture, and a page whose protocol document passes 96 MiB closes the client. The owner accepted this for now.
- Open item (owner): prerender targets, same-process frames beyond `frameDepth` and roots made after the walk are counted. Left for C5c.
- Open item (owner): a hung or crashing frame during the count, and a page 100,000 levels deep, are not tested in Chrome. The owner called that acceptable.
- Shards: the new files changed how the Node shards split, and node shard 1 failed in CI on `cost.test.ts` ("no memory was read") three times and once on `open-live.test.ts`. Both pass alone. `SLOW_TESTS` now lists `cdp-scroll.test.ts` (31 s) and `cdp-capture-shadow.test.ts` (9 s), measured alone, which moves `cost.test.ts` to another shard.
- `make ci` result: the checks of the PR on GitHub (see it).

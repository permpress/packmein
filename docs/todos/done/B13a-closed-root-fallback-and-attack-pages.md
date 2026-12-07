# B13a: Fall back to the tracker, report suspect getters, and attack the shadow tree

> **Decided 2026-12-07 (D151, D153, D154, D156).** The owner chose 'Yes, fall back (Recommended)', 'Yes (Recommended)', 'Yes, one small todo (Recommended)' and, for the `tracked` gap, 'Keep and document the gap (Recommended)'.

| Field | Value |
|---|---|
| ID | `B13a` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (follow-up to the shadow-tree row); decisions D59, D151, D153, D154, D156 |
| Depends on | B13 |
| ADRs | None |
| Branch | `feat/b13a-closed-root-fallback` |
| PR title | `fix(browser): fall back to the tracker and test the shadow tree against attacks` |
| Size | S (about 40 changed lines in `src`, about 200 in tests and pages, plus docs) |
| PR | — |

## Goal

Finish three things that B13's review left open. A host's `closedShadowRoot` that has no answer for a root the tracker knows no longer hides that root. A walk whose getters are suspect no longer reports `shadowRoots: 'tracked'`. The shadow tree gets the hostile-page tests and the end-to-end hook test that B13 skipped. The README and the `Report` docs also say what `tracked` misses.

## Context

- [B13](../done/B13-shadow-trees.md) record, Deviations and Reviews: the host's function replaces the install script's lookup whole, `shadowRoots` is `tracked` for any host hook, and the E10 attack pages and a real `snapshot(document, options, hooks)` test were "not done".
- `packages/browser/src/walk.ts`, `closedRootsFor`: returns the host's hook with `isIntact: () => true` and drops the early tracker. `walkInstalled` sets `shadowRoots` from `closedRoots?.isIntact()` only.
- `packages/browser/src/install.ts`: `early` and `late` receive `suspects` (the getters that do not look native). An early install with suspects adds a `getters-replaced` loss; `late` sets `getters` to `late-flagged`.
- `packages/harness/test/snapshot-pages.ts`: `BASE_BODY` and `ATTACKS`, the E10 attack pages used by `snapshot-hostile.test.ts` and `cdp-capture-text.test.ts`.
- D152: the lookup stays off the hook object, so a frame's closed roots come only from a host `closedShadowRoot`. This todo does not change that.

## Scope

**In scope:**

1. **Fall back to the tracker (D153).** When the options carry `closedShadowRoot` and it returns `null` for a host, the walk asks the early tracker, if one exists, and uses its answer. The saved `ShadowRoot.host` check applies to the tracker's answer too, as it does to the host's. A host answer that is not `null` still wins, and a refused answer still counts as unreadable and does not fall back.
2. **Suspect getters make `shadowRoots` `open-only` (D154).** The signal is the install's `suspects`: the list from `saveGetters` is not empty, in `early` and in `late`. A walk where that holds reports `open-only`, even with a host hook, because the getters that vouch for the hook's answer (`ShadowRoot.host`, `shadowRoot`) may be replaced. The late frame comparison (`differs-from-frame`) alone does not change the field, since it is a judgement of the read and the field's value must not move after the tree is read. A late install with no suspects keeps `tracked` when the host passes a hook, and stays `open-only` without one. Put the signal on `Installed` as one readonly boolean (`getterSuspects`), set in `early` and `late`.
3. **Shadow-tree attacks and an end-to-end hook test (D156).** Add a shadow tree to the E10 attack pages (`BASE_BODY`) with attacks on `Element.prototype.attachShadow`, the `ShadowRoot.prototype.host` getter and `WeakMap.prototype.get`, `set` and `has`. Add one Chrome test that calls `snapshot(document, options, hooks)` with a `closedShadowRoot` hook and reads the text inside a closed root from the output.
4. **Document the `tracked` gap (D151).** The browser README already lists the misses. Copy the list into the `Report.shadowRoots` doc comment in `packages/core/src/report.ts` and into `packages/core/README.md` where the report's fields are described. The list: roots that the HTML parser makes from `<template shadowrootmode="closed">`, roots made by `setHTMLUnsafe`, roots made by cloning a host with a clonable root, roots made through an `iframe`'s realm, and roots made before a late injection.

**Out of scope:**

- Exposing the lookup on the hook object, a rename of `tracked`, wrapping `setHTMLUnsafe`, `cloneNode` or an iframe's `attachShadow` (D151, D152).
- Frames: [B14](../done/B14-frames.md) keeps one `shadowRoots` value for the whole capture.
- The `shadow-root-dropped` detail text, confirmed as built (D155).

## Target files

| File | Change |
|---|---|
| `packages/browser/src/walk.ts` | `closedRootsFor` combines the host's hook with the tracker; `walkInstalled` reports `open-only` when `installed.getterSuspects` |
| `packages/browser/src/install.ts` | `Installed.getterSuspects`, set from `suspects` in `early` and `late` |
| `packages/browser/src/generated/injected.ts` | Rebuilt by `pnpm --filter @packmein/browser bundle` |
| `packages/browser/README.md` | The table row for suspect getters; the fallback rule |
| `packages/core/src/report.ts`, `packages/core/README.md` | What `tracked` misses |
| `packages/harness/test/snapshot-pages.ts` | A shadow tree in `BASE_BODY` and the three attacks |
| `packages/harness/test/snapshot-shadow.test.ts` | Fallback and suspect-getter cases |
| `packages/harness/test/snapshot-hostile.test.ts` | The new attack expectations |
| `packages/harness/test/snapshot-hook.test.ts` (new) | The end-to-end hook test in Chrome |

## Steps

- [x] 1. Read B13's record and `closedRootsFor`. Confirm that `walkInstalled` is the only place that sets `shadowRoots`.
- [x] 2. Add `getterSuspects` to `Installed`; set it in `early` and `late`. Test it with a page that replaces `Node.prototype.firstChild` before the install.
- [x] 3. Make `closedRootsFor` return a lookup that asks the host first and the tracker second, with the host-check on both answers. Make `isIntact` the tracker's when a tracker exists and `true` otherwise.
- [x] 4. Make `walkInstalled` report `open-only` when `installed.getterSuspects` is true.
- [x] 5. Add the shadow tree and the attacks to `BASE_BODY` and `ATTACKS`; update every expectation that counts the base body's records.
- [x] 6. Write the Chrome test for `snapshot(document, options, hooks)`.
- [x] 7. Write the README and `Report` doc changes. Rebuild the bundle.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| Host hook returns `null` for host H; the tracker holds H's closed root | The root is read from the tracker; `shadowRoots` is `tracked`; no loss |
| Host hook returns the root for H; the tracker holds a different root for H | The host's root is used |
| Host hook returns `null`; the tracker holds nothing | No root is recorded and no loss; the host is walked as if it had none |
| Host hook returns a forged object; the tracker holds the real root | The answer is refused and counted unreadable: one `shadow-root-dropped` loss, no fallback |
| Host hook throws | Counted as unreadable, as in B13; no fallback |
| Early install with one suspect getter (`Node.prototype.firstChild` replaced before the install) | `getters-replaced` loss as before; `shadowRoots` is `open-only` |
| Late install, no suspects, no hook | `open-only`, as before |
| Late install, no suspects, host hook | `tracked` |
| Late install with one suspect, host hook | `open-only` |
| Late install, no suspects, the frame comparison says `differs` | `shadowRoots` unchanged from the install's rule |
| Page replaces `ShadowRoot.prototype.host` after the install | The walk reads through the saved getter; every root is still read; `shadowRoots` is `tracked` |
| Page replaces `WeakMap.prototype.get`, `set` and `has` after the install | Closed roots made before and after are still read through the saved functions |
| Page replaces `attachShadow` after the install with a function that calls the wrapper | `shadowRoots` is `open-only`, as B13 says |

## Acceptance criteria

- The two fallback cases and the suspect-getter cases above pass with the numbers in Tests.
- The attack pages with a shadow tree return the same records as the control page, bar the attack's own effects, in Chrome and in the fake-DOM walker.
- `snapshot(document, options, hooks)` in Chrome returns a file whose text includes the closed root's text, with `shadowRoots: 'tracked'` and status `complete`.
- The README and `Report.shadowRoots` name the five misses of D151.
- `pnpm run check-code` and the GitHub `code` job pass.

## Tests

Numbers are minimums and exact counts.

- `snapshot-shadow.test.ts`: 9 new cases, one per row of the first nine edge cases. In the fallback case with one closed root in a host with 2 light children, the walk returns 1 `shadow` operation, the root's text equals `'closed text'`, `losses.length` equals 0 and `shadowRoots` equals `'tracked'`. In the forged-answer case, `losses.length` equals 1, with code `shadow-root-dropped`, and the report is `partial`.
- `snapshot-hostile.test.ts`: 3 new attacks, 3 more rows in `ATTACKS`, each with a `late` expectation. Each attack page holds 1 open root and 2 closed roots (one made before the attack runs, one after). Each page has 3 `shadow` operations in the walker's output, the same as the control page. Numbers of records for the base body change by the shadow tree's size; the test states the new total once, as a constant.
- `snapshot-hook.test.ts`: 1 Chrome case, run once on the harness's isolated Chrome. The page has 1 closed root made by script before the capture, the hook passes the real root, the file holds the text, `report.shadowRoots` equals `'tracked'`, `report.status` equals `'complete'`, and `report.losses.length` equals 0. A second assertion in the same case: the hook answers `null` for a root on a different host, and the file lacks that root's text.
- Planted fault, run once and removed: make `closedRootsFor` skip the fallback; the fallback case must fail.

## Verification

```sh
pnpm --filter @packmein/browser bundle
pnpm run check-code
node --test packages/harness/test/snapshot-shadow.test.ts
node --test packages/harness/test/snapshot-hostile.test.ts
node --test packages/harness/test/snapshot-hook.test.ts
```

Run the three Chrome test files one at a time.

## Docs to update

The browser README (the table of how the walk ran, and the fallback rule), the core README and the `Report.shadowRoots` comment (the `tracked` gap), `docs/agents/layout.md` if a file is added, the plan's 9.2 row, and `docs/todos/ready/README.md`.

## Risks and open questions

- The signal for D154 is our reading: the owner said 'suspect getters' and the code has one list of them, `suspects`. A late install with no suspects stays `tracked` with a host hook, because `getters-unverified` already says the late read is not proof (D50). If the owner wants every late install `open-only`, one condition changes.
- Adding records to `BASE_BODY` changes the expected counts of the attack tests. The count is stated once, so a later change touches one line.

## Definition of done

- [x] Code, tests and docs as listed
- [x] `make ci` passes through the shared queue
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-07)

### What was built

- **Fallback (D153).** `closedRootsFor` in `walk.ts` combines the host's `closedShadowRoot` with the early hook's tracker. The host's hook answers first. Only an answer of `null` or `undefined` makes the walk ask the tracker. A host answer of any other kind wins, a refused answer counts as unreadable, and a throw counts as unreadable too: neither falls back. The saved `ShadowRoot.host` check in `rootOf` applies to both answers. `isIntact` is the tracker's when one exists, and `true` otherwise.
- **Suspect getters (D154).** `Installed.getterSuspects` is true when `saveGetters` listed a suspect, set in `early` and in `late`. `walkInstalled` reports `open-only` when it is true. The late frame comparison does not change the field.
- **Attack pages (D156).** `BASE_BODY` now holds three shadow hosts. `pageHtml` makes the open root and one closed root before a page's `ready` script and a second closed root after it. Three attacks were added: `attachShadow` replaced by a function that calls the wrapper, the `ShadowRoot.host` getter replaced, and `WeakMap` `get`, `set` and `has` replaced. The early-install tests check the count of `shadow` operations (3), the mode and text of each root, and `shadowRoots`. The late test checks that one root (the open one) is read on the unflagged pages.
- **Hook test (D156).** `snapshot-hook.test.ts` runs the capture of `snapshot(document, options, hooks)` in Chrome in an isolated world (no tracker), with a hook that knows one closed root and answers `null` for another. The file holds the first root's text and lacks the second's. The report is `complete`, `tracked`, with no loss.
- **Docs (D151).** The five misses of `tracked` are in the `Report.shadowRoots` and `SHADOW_ROOTS_SOURCES` comments, the core README and the browser README. The browser README also has the suspect-getter row and the fallback rule.
- **Tests.** `snapshot-shadow.test.ts` gained 12 cases: fallback on `null`, fallback on `undefined`, no second root, nothing to fall back to, forged answer, throwing hook, early suspect, late with no suspect (no hook, hook), late suspect with a hook, a replaced `attachShadow` with a hook, and a late frame comparison alone. Planted fault: with the fallback skipped, the fallback case fails, and the fault was removed.

### Deviations

- **Row 2 of the edge-case table** (the host's root against a different root in the tracker) cannot be built: one host cannot hold two shadow roots. The test shows that the tracker adds no second root. The forged-answer test shows the order, because asking the tracker first would read the real root and drop the loss.
- **No fake-DOM walker exists**, so the acceptance line "in the fake-DOM walker" is covered by Chrome tests only. These skip under Bun.
- **The `ShadowRoot.host` attack read late** drops the open root with `shadow-root-dropped` (the saved getter is the page's fake). No test pins that.
- **The host's hook is called with the walk options as `this`**, where B13 passed the lookup object. A hook should not use `this`.
- **The hook test uses `run` of the injected script**, which calls `snapshotWith`. `snapshot` itself installs late, so its report carries `getters-unverified` and cannot be `complete` with no loss.
- **`BASE_BODY` roots use `textContent`**, not markup, because the `selfRemoving` helper of the hostile test matches script text with `[^<]*`.

### Reviews

- **Round one, Opus, single area (walker against a hostile page).** No bug. Fixed: no test for a replaced `attachShadow` with a host hook, none for an `undefined` answer, a README row that contradicted the new rule. Noted: the host's `null` inside a frame means no root, because the tracker cannot answer for frames (now in the README).
- **Round two, Opus, independent, whole diff.** No bug. Fixed: a stale `snapshot` doc comment, a stale `SHADOW_ROOTS_SOURCES` comment, two stale `walk.ts` comments, and the attack test that counted roots but never checked their content (it now checks mode and text). Not done: the late-read expectation for the `host` attack; one Chrome per late case (kept for isolation).
- **Readability review**, fresh subagent given the diff and the skill: 10 findings. Fixed in a separate `refactor` commit: the double negative in the fallback, comments, a shared `shadowOpsOf`, a test name. Not done: a shared `inOwnSession` helper and the `ready` wrapper's layout.
- **Prose.** Written with the `writing` skill. `writing-review` was a self-review, not independent.

### Verification

- `pnpm run check-code` passes.
- Whole suites: `packages/core` 726 pass, `packages/browser` 43 pass.
- Chrome files, each alone under `perl -e 'alarm N; exec @ARGV'`: `snapshot-shadow` 39 pass, `snapshot-hook` 1, `snapshot-hostile` 7. Load was above 100 for a while; no test failed from load.
- `make ci` with Bun: GitHub's `code` job is the gate. The local queue was not used, because other agents' suites were running and the load average was over 100.
- No changeset (D23).

### Open

- The owner questions are in the PR and the hand-back report.
- Answered 2026-12-07 (D168): the hook gets `this` undefined and a replaced `ShadowRoot.host` getter keeps `shadow-root-dropped`. [B13b](../ready/B13b-closed-root-fallback-order-and-this.md) builds it.
- Answered 2026-12-07 (D174): until C5c is built, a Chrome-route page with unreadable closed roots is `partial` with `shadow-root-dropped`. [C5e](../ready/C5e-report-partial-for-unreadable-closed-roots.md) builds it.

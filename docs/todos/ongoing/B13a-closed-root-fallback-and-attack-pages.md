# B13a: Fall back to the tracker, report suspect getters, and attack the shadow tree

> **Decided 2026-12-07 (D151, D153, D154, D156).** The owner chose 'Yes, fall back (Recommended)', 'Yes (Recommended)', 'Yes, one small todo (Recommended)' and, for the `tracked` gap, 'Keep and document the gap (Recommended)'.

| Field | Value |
|---|---|
| ID | `B13a` |
| Status | `ongoing` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (follow-up to the shadow-tree row); decisions D59, D151, D153, D154, D156 |
| Depends on | B13 |
| ADRs | None |
| Branch | `fix/b13a-closed-root-fallback` |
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

- [ ] 1. Read B13's record and `closedRootsFor`. Confirm that `walkInstalled` is the only place that sets `shadowRoots`.
- [ ] 2. Add `getterSuspects` to `Installed`; set it in `early` and `late`. Test it with a page that replaces `Node.prototype.firstChild` before the install.
- [ ] 3. Make `closedRootsFor` return a lookup that asks the host first and the tracker second, with the host-check on both answers. Make `isIntact` the tracker's when a tracker exists and `true` otherwise.
- [ ] 4. Make `walkInstalled` report `open-only` when `installed.getterSuspects` is true.
- [ ] 5. Add the shadow tree and the attacks to `BASE_BODY` and `ATTACKS`; update every expectation that counts the base body's records.
- [ ] 6. Write the Chrome test for `snapshot(document, options, hooks)`.
- [ ] 7. Write the README and `Report` doc changes. Rebuild the bundle.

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

- [ ] Code, tests and docs as listed
- [ ] `make ci` passes through the shared queue
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

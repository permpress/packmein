# B10b: Report an informational note for a late walk that raised no flag

| Field | Value |
|---|---|
| ID | `B10b` |
| Status | `ongoing` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.4 and 9.2 (follow-up to row 10); decisions D22, D27, D41 and D50 |
| Depends on | B10 |
| ADRs | None |
| Branch | `feat/b10b-late-unverified-note` |
| PR title | `feat(browser): note that a late walk's getters are unverified` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Make every late walk say that its getters could not be shown clean, without making the capture `partial` when nothing is flagged. The owner first decided (D41) that a walk whose hook was installed late and that no check flagged may not report `complete`, because a page that wraps the native getters in a Proxy passes every late check. The owner then read the consequence, that a page-route `snapshot()` is always a late walk and so every page-route capture would be `partial`, and chose 'Partial only when something suggests a replaced getter' (D50, 2026-12-05). D50 supersedes D41 for the unflagged case.

The walker therefore does three things on a late walk. It adds the informational loss `getters-unverified` every time. It stays `complete` when the frame check finds nothing. It is `partial` when the check flags a replaced getter, through the existing `getters-replaced`. [B10](../done/B10-page-walker-and-bundle.md) built the unflagged case as `complete` with `getters: 'late-unflagged'`, and that status stays; this todo adds the note.

## Context

- [B10's Implementation Record](../done/B10-page-walker-and-bundle.md): the `getters` values, `getters-replaced` and the open question this todo closes.
- D22 and [E10](../../research/capture-engine/clean-getters.md): a late save is wrong on 32 of 66 hostile pages, and 4 of the 32 are silent.
- D27 and `LOSS_DROPS_CONTENT` in `packages/core/src/losses.ts`: a file is `partial` only when a loss in that table is `true`; a code with no row counts as content, so the new code needs its `false` row.
- `late()` in `packages/browser/src/install.ts` builds the judgement for `mode: 'late'`; `getters-replaced` is added there for a flagged walk.
- D41 and D50 in the plan, section 4.

## Scope

**In scope:** a new informational loss code, proposed name `getters-unverified`, classified `false` in `LOSS_DROPS_CONTENT`; the walker adds it on every late walk, flagged or not; core, browser and harness tests and READMEs.

**Out of scope:** the status of a flagged walk, which stays `partial` through `getters-replaced`; the `getters` values; a way to turn the loss off; any change to the early and isolated modes.

## Target files

| File | Change |
|---|---|
| `packages/core/src/report.ts`, `losses.ts` | add `getters-unverified` to `LOSS_CODES`, with `LOSS_DROPS_CONTENT['getters-unverified'] = false` and a comment that says why (D50): it informs and drops nothing the walker saw |
| `packages/browser/src/install.ts` | in `late()`'s `judge`, add the loss on every late walk; its `detail` says the getters were saved after the page's scripts ran and could not be shown clean, and that callers who need proof use the early hook |
| `packages/browser/src/generated/injected.ts` | rebuilt with `pnpm --filter @packmein/browser bundle` |
| `packages/core/test/report.test.ts`, `packages/harness/test/snapshot-walk.test.ts`, `snapshot-hostile.test.ts` | expectations for a late walk gain the `getters-unverified` loss and stay `complete` when unflagged |
| `packages/core/README.md`, `packages/browser/README.md` | say that a late capture carries `getters-unverified` and is `complete` unless a getter is flagged |
| `docs/plans/packmein-v1.md` | section 4, D22, D41 and D50 notes: the loss name; section 9.2 row for B10b |

## Name and justification of the loss

`getters-unverified` says what is true: the walker did not verify the getters it used, because it could not. It is not `getters-replaced`, which claims a replacement was seen. It is informational under D27 because the walker has no sign that content was dropped; it only cannot rule out a page built to hide its tampering. A reader of the file sees no difference, so D32's policy test does not apply either. `LOSS_DROPS_CONTENT['getters-unverified']` is `false`. Do not use `getters-unchecked` with `true`, the earlier proposal of this todo.

## Steps

- [ ] Add the code and its `false` table row; the typecheck forces the row.
- [ ] Add the loss in `late()`'s `judge` for every late walk; leave the `getters` values and the status rule alone.
- [ ] Rebuild the bundle and commit it (`test/bundle.test.ts` fails on a stale file).
- [ ] Change the expectations that assumed `complete`; add the tests below.
- [ ] Update the READMEs and the plan note.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A clean page, hook installed late (`snapshot()` in a page) | `getters: 'late-unflagged'`, loss `getters-unverified`, `status: 'complete'` |
| A page that replaced `Node.prototype.firstChild` before install | `getters-replaced` and `getters-unverified`, `late-flagged`, `partial` |
| A page that wraps the getters in a Proxy, in both realms | `getters-unverified`, `complete`: the accepted residual of D50, because the check finds nothing |
| Hook installed at document start | `early`; no loss; `complete` if nothing else is lost |
| Isolated world with saved getters | `isolated`; no loss |
| `frame-unavailable` set and no suspect | Both the flag and `getters-unverified`; `complete` |
| A late walk of a page that already has a content-dropping loss | One `getters-unverified`; `partial` from the other loss; the log keeps one loss per code |
| A report read from before this change (no such code) | Still valid; the code is optional |

## Acceptance criteria

Every late walk reports `getters-unverified`; a clean late walk is `complete`, and a flagged one is `partial`; early and isolated walks are unchanged; the table has a `false` row; the bundle is current. `make ci` passes.

## Tests

At least 6 cases: the table rows above in the harness (real Chrome, one session) and the table-row test in core. Add one case for `LOSS_DROPS_CONTENT`: the new code is `false`, and a report with only that loss is `complete`. Planted fault: drop the loss in `judge` and show the late-clean test fail.

## Verification

```sh
pnpm -r run build
node --test packages/core/test/report.test.ts packages/harness/test/snapshot-walk.test.ts
make ci
```

Run `make ci` alone, never beside another run (`docs/agents/commands.md`).

## Docs to update

Plan section 9.2 and the D22 notes; `packages/core/README.md` and `packages/browser/README.md`.

## Risks and open questions

- **A page built to hide its tampering passes the check and stays `complete`.** That is the owner's choice (D50): `partial` only when something suggests a replaced getter. Callers who need proof use the Chrome step's early hook, which saves the getters before page scripts run (D22).
- **Every in-page `snapshot()` is late**, so every page-route capture carries `getters-unverified`. The loss is informational, so fixtures whose `page` route expects `complete` keep that status but gain the loss in their expected list.
- **The proposed name** is ours; the owner may prefer another.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

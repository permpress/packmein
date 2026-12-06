# B10b: Report `partial` for a late walk that raised no flag

| Field | Value |
|---|---|
| ID | `B10b` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.4 and 9.2 (follow-up to row 10); decisions D22, D27 and D41 |
| Depends on | B10 |
| ADRs | None |
| Branch | `feat/b10b-late-unflagged-partial` |
| PR title | `feat(browser): report partial for a late walk that no check flagged` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Make a walk whose hook was installed late, with no check raising a flag, report `partial`. The owner decided on 2026-12-05 (D41) that such a walk may not report `complete`: a page that wraps the native getters in a Proxy passes every late check, so the walker cannot show that it read the true tree. [B10](../done/B10-page-walker-and-bundle.md) built it as `complete` with `getters: 'late-unflagged'`. This todo adds a loss that drops content, so `pack` derives `partial` (D27).

## Context

- [B10's Implementation Record](../done/B10-page-walker-and-bundle.md): the `getters` values, `getters-replaced` and the open question this todo closes.
- D22 and [E10](../../research/capture-engine/clean-getters.md): a late save is wrong on 32 of 66 hostile pages, and 4 of the 32 are silent.
- D27 and `LOSS_DROPS_CONTENT` in `packages/core/src/losses.ts`: a file is `partial` only when a loss in that table is `true`; a code with no row counts as content.
- `late()` in `packages/browser/src/install.ts` builds the judgement for `mode: 'late'`; `getters-replaced` is added there for a flagged walk.

## Scope

**In scope:** a new loss code, proposed name `getters-unchecked`, classified `true` in `LOSS_DROPS_CONTENT`; the walker adds it when `mode` is `late` and the judgement is not flagged; core, browser and harness tests and READMEs.

**Out of scope:** `getters: 'late-flagged'`, which already reports `getters-replaced` and `partial`; a way to turn the loss off; any change to the early and isolated modes.

## Target files

| File | Change |
|---|---|
| `packages/core/src/report.ts`, `losses.ts` | add `getters-unchecked` to `LOSS_CODES`, with `LOSS_DROPS_CONTENT['getters-unchecked'] = true` and a comment that says why (D41) |
| `packages/browser/src/install.ts` | in `late()`'s `judge`, add the loss when the walk is not flagged; its `detail` says the getters were saved after the page's scripts ran and could not be shown clean |
| `packages/browser/src/generated/injected.ts` | rebuilt with `pnpm --filter @packmein/browser bundle` |
| `packages/core/test/report.test.ts`, `packages/harness/test/snapshot-walk.test.ts`, `snapshot-hostile.test.ts` | expectations that read `complete` for a late walk now read `partial` |
| `packages/core/README.md`, `packages/browser/README.md` | say that a late, unflagged capture is `partial` |
| `docs/plans/packmein-v1.md` | section 4, D22 and D41 notes: the loss name |

## Name and justification of the loss

`getters-unchecked` says what is true: the walker did not check the getters it used, because it could not. It is not `getters-replaced`, which claims a replacement was seen. It follows D27 because the walker cannot say content was kept: a Proxy page can change what the walk reads, and that is content. D32's policy test fails too, since a reader of the page could see a difference. So it counts as content (`true`) until a later decision says otherwise.

## Steps

- [ ] Add the code and its table row; the typecheck forces the row.
- [ ] Add the loss in `late()`'s `judge` for the unflagged case; leave the `getters` value `late-unflagged`.
- [ ] Rebuild the bundle and commit it (`test/bundle.test.ts` fails on a stale file).
- [ ] Change the expectations that assumed `complete`; add the tests below.
- [ ] Update the READMEs and the plan note.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A clean page, hook installed late (`snapshot()` in a page) | `getters: 'late-unflagged'`, loss `getters-unchecked`, `status: 'partial'` |
| A page that replaced `Node.prototype.firstChild` before install | `getters-replaced` only, `late-flagged`, `partial`; no second loss |
| A page that wraps the getters in a Proxy, in both realms | `getters-unchecked`, `partial` (the case D41 is for) |
| Hook installed at document start | `early`; no loss; `complete` if nothing else is lost |
| Isolated world with saved getters | `isolated`; no loss |
| `frame-unavailable` set and no suspect | Both the flag and `getters-unchecked`; `partial` |
| A late walk of a page that already has other losses | One `getters-unchecked`; the log keeps one loss per code |
| A report read from before this change (no such code) | Still valid; the code is optional |

## Acceptance criteria

Every late walk of a clean page reports `getters-unchecked` and `partial`; early and isolated walks are unchanged; the table has a row; the bundle is current. `make ci` passes.

## Tests

At least 6 cases: the table rows above in the harness (real Chrome, one session) and the table-row test in core. Planted fault: drop the loss in `judge` and show the late-clean test fail.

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

- **Every in-page `snapshot()` is late**, so every page-route capture is now `partial`. That is the owner's decision (D41), and it makes the page route a worse fit for a `complete` result until a host can install at document start. Fixtures whose `page` route expects `complete` change.
- **The proposed name** is ours; the owner may prefer another.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

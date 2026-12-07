# C5d: Frame capture follow-ups: a failed tree is an error, owner lookup cost and four missing Chrome tests

> **Decided 2026-12-07 (D167, D172).** A tree that failed is an error for the capture, not a loss per frame. The owner accepted reusing `wait-timed-out` and `getters-unverified`, keeping the 30 s frame read limit until E13, and naming no cycle.

| Field | Value |
|---|---|
| ID | `C5d` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.4 (C5b); decisions D87, D89, D90, D113, D167, D172 |
| Depends on | C5b, B14a |
| ADRs | None |
| Branch | `fix/c5d-frame-capture-follow-ups` |
| PR title | `fix(cdp): fail the capture when the target tree failed and test frames in real Chrome` |
| Size | S to M (about 150 changed lines in `src`, plus the Chrome tests; if the whole passes about 900, the tests go to their own PR, D169) |
| PR | — |

## Goal

Close the open items of the [C5b record](../done/C5b-cdp-frames.md). (1) `readChildFrames` reads frames even when `tree.failed` says a setup threw; make the capture end with an error then, not with every frame lost one by one (D167). (2) Cut the cost of owner lookup, which runs two commands for every local descendant, at every depth of the walk. (3) Add the Chrome tests that run on fakes only: a hostile parent that moves an `iframe`, `srcdoc` inside a cross-origin frame, and a frame that navigates between the wait and its read.

## Context

- C5b record, "Open": the first, second, fourth and sixth items are this todo's. The third (a frame attached before `addSetup`) and the fifth (a prerender detaching the old target) stay open; the fifth waits for E13 and a real prerender.
- `packages/cdp/src/frames.ts`: `readChildFrames`, `DOM.getFrameOwner` and `DOM.resolveNode` (about lines 120 to 140), `frameReadMs` (30 s, D172), and the loss reasons.
- `packages/cdp/src/targets.ts`: `TargetTree`, `failed`, `addSetup`.
- [B14a](../done/B14a-captured-frames-lose-nothing.md): the frame identity (`parent`, `index`) that the owner lookup serves.
- D172: reuse `wait-timed-out` and `getters-unverified`, keep the 30 s limit until E13 reports, and name no cycle. Nothing here adds a loss code or a cycle name.
- The Chrome tests in `packages/harness/test/cdp-capture-frames.test.ts` and the `frames` fixture.

## Scope

**In scope:** the error for a failed tree and its error code; a cheaper owner lookup with a measurement; the Chrome tests named above; docs.

**Out of scope:** E13 (crash on Linux); prerender detaching the old target; the frame read limit; naming cycles; closed shadow roots (C5c).

## Target files

| File | Change |
|---|---|
| `packages/cdp/src/frames.ts` | read `tree.failed` before reading frames and raise the error; ask for owners once per parent, not twice per descendant at every depth |
| `packages/cdp/src/driver.ts` (where the capture calls `readChildFrames`) | the same check at the capture level |
| `packages/cdp/test/frames.test.ts` | failed tree on scripted sessions; command count of the lookup |
| `packages/harness/test/cdp-capture-frames.test.ts` | the three Chrome tests |
| `packages/harness/fixtures/` or inline pages | a page whose script moves an `iframe` (`appendChild` into another parent) after the top walk |
| `packages/cdp/README.md`, `docs/agents/layout.md` | the error and the lookup rule |

## Steps

- [ ] Check the dependencies: `ls docs/todos/done/C5b-*.md docs/todos/done/B14a-*.md` lists both.
- [ ] Failed tree: `TargetTree.failed` is an `AbortSignal` whose reason is what the setup threw. Check `tree.failed.aborted` in `driver.ts` before `readChildFrames` (line 364) and again inside it before each frame, and throw the reason, so the capture ends with the error the setup raised. Add no error code: the codes in `packages/core/src/errors.ts` are fixed, and the reason already carries one or is wrapped as `namedFailure` does. A failed capture closes its tab as other errors do.
- [ ] Count commands. Write a scripted-session test that records every `DOM.getFrameOwner` and `DOM.resolveNode` call for a page with a parent holding 10 local descendants at depth 3, and assert the count after your change is lower than today's (state both numbers in the test).
- [ ] Lookup: ask once for the owners of the frames that need a read (those the walk left as requests), not for every local descendant. Keep the match on `parent:index`.
- [ ] Hostile parent: a page whose script moves the `iframe` after the top walk. Expected: the frame is read once, matched by its owner and not by its address, or reported unreadable with a reason; the capture ends.
- [ ] `srcdoc` inside a cross-origin frame: a child frame on the second origin holding an `iframe srcdoc`. Expected: read through the child's own session, text present.
- [ ] A frame navigating between the wait and the read: the frame's address changes after `wait` settles. Expected: a defined result (read of the new document with a loss, or `frame-unreadable`); assert it and write it in the README.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `tree.failed` set before the child reads | The capture rejects; no frame is read |
| `tree.failed` set while frames are being read | The capture rejects; open owner objects are released |
| Page with no frames | No owner command at all |
| 10 local descendants at depth 3 | Fewer commands than before, and the same frame ids |
| A hostile parent moves an `iframe` | No frame read twice; no frame attached to the wrong parent |
| `srcdoc` in a cross-origin frame | Text read |
| A frame navigates between wait and read | The result named in the README |

## Acceptance criteria

A failed tree is an error. The lookup commands drop as the test states. The three Chrome tests pass on Linux and macOS Chrome.

## Tests

Scripted-session tests (at least 5) and three Chrome tests. Planted fault: ignore `tree.failed`; the first row fails.

## Verification

```sh
pnpm --filter @packmein/cdp exec node --test test/frames.test.ts
pnpm --filter @packmein/harness exec node --test test/cdp-capture-frames.test.ts
make check
make test
```

## Docs to update

`packages/cdp/README.md`; `docs/agents/layout.md`; C5b's "Open" lines point here; plan section 9.4.

## Risks and open questions

- The hostile-parent test depends on timing: use a script that moves the frame in response to a message the test sends, not on a timer.
- If the Chrome tests make this PR pass about 900 changed lines, move them to a second PR (D169) and say so in the first.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

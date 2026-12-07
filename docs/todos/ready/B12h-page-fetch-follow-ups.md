# B12h: Page fetch follow-ups: a 30 s deadline, prefixed handles and a hardened fetch stage

> **Decided 2026-12-07 (D166, D170).** The owner set the per-resource deadline in a page to 30 s by default, and accepted B12b's other answers as built.

| Field | Value |
|---|---|
| ID | `B12h` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (row 11 onward, resources); decisions D66, D74, D166, D170 |
| Depends on | B12b |
| ADRs | None |
| Branch | `fix/b12h-page-fetch-follow-ups` |
| PR title | `fix(browser): add a per-resource deadline, prefix walked handles and harden the fetch stage` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Close three open items of [B12b](../done/B12b-page-fetch-and-images.md). (1) A body that stalls holds the whole capture; give each fetched resource a deadline of 30 s by default, and make a stalled body a failed resource. (2) A host `captureFrame` that returns `resource` items with the same handle as a walked image makes `pack` refuse the capture; give the walk's handles a prefix. (3) After the walk, the fetch stage reads through the page's own `Array`, typed-array and `Promise` methods; use saved ones.

## Context

- B12b's record, "Deviations" and "Open": the three items, in its words.
- `packages/browser/src/fetch-in-page.ts` (`createPageFetcher`, its own `AbortController`), `resource-items.ts` (the post-walk stage), `resource-requests.ts` (`uniqueHandle`, around line 90), `getters.ts` (what is saved today).
- B10's early hook and E10: the page's built-ins are its own once the synchronous copy is done; `new-document` mode does not protect this stage.
- `timeouts` is refused in a page (B12b). The deadline is a fixed default, not an option, until an owner decision adds one.

## Scope

**In scope:** the deadline and its failure; the handle prefix and how `pack` and the report show handles; saved methods for the fetch stage; tests in Node and Chrome.

**Out of scope:** a `timeouts` option in a page; CSP `connect-src` blocks; detecting re-fetched bytes (D74); srcset and fonts (B12c, B12d).

## Target files

| File | Change |
|---|---|
| `packages/browser/src/fetch-in-page.ts` | a 30 s deadline per resource (a constant `PAGE_FETCH_DEADLINE_MS`) that aborts the fetch and the body read; the result is `failed` |
| `packages/browser/src/resource-requests.ts` | handles carry a prefix that a host's own handles cannot use |
| `packages/browser/src/getters.ts`, `resource-items.ts` | save and use `Array`, typed-array and `Promise` methods that the fetch stage reads |
| `packages/browser/test/fetch-in-page.test.ts`, `resource-items.test.ts` | deadline and hardening rows with fake clocks |
| `packages/harness/test/snapshot-image.test.ts` | Chrome rows below |
| `packages/browser/README.md`, `docs/agents/layout.md` | the deadline and the prefix |

## Steps

- [ ] Check the dependency: `ls docs/todos/done/B12b-*.md` lists the file.
- [ ] Deadline: start the timer when the request starts; abort on expiry through the stage's own `AbortController`; make the loss detail say the deadline passed, without the page's text. A host-supplied signal still works and counts first.
- [ ] Use a timer the page cannot replace: save `setTimeout` and `clearTimeout` in `getters.ts` with the other saved functions, and if a page lacks them, run with no deadline and report `getters-unverified`.
- [ ] Prefix: pick one that cannot appear as a host handle by construction and say why in a comment. Check what the loss detail and `Report.resources` show; a credential-free address must still be what a reader sees (B12b's rule).
- [ ] Hardening: list every `Array.prototype`, typed-array and `Promise` member the stage uses (`push`, `set`, `subarray`, `then`, `Promise.resolve` and the rest, read from the code) and call the saved ones. Replacing any of them in the page must not change the result.
- [ ] Add the rows below.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A body that sends 1 KiB and stalls | After 30 s (fake clock) the resource is `failed`; the other images are embedded; the capture ends |
| A header that never arrives | The same |
| A body that finishes at 29.9 s | Embedded |
| A host-supplied signal that aborts first | The host's reason wins, as today |
| A host `captureFrame` returning an item with the handle `quarters.png` | No clash with the walked image of the same name |
| The page replaces `Array.prototype.push`, `Uint8Array.prototype.set`, `Promise.prototype.then` after the walk | The image is still fetched and embedded; no page code runs |
| The page replaces `setTimeout` | The deadline still fires |

## Acceptance criteria

No capture waits longer than 30 s for one resource. A host handle never clashes with a walked one. The hostile replacements change nothing in the output.

## Tests

At least 6 Node cases with a fake clock and 3 Chrome cases (stalled body served by the harness server, host `captureFrame` clash, replaced built-ins after the walk). Planted fault: remove the abort; the stall row hangs and fails by its step limit.

## Verification

```sh
pnpm --filter @packmein/browser exec node --test test/fetch-in-page.test.ts test/resource-items.test.ts
pnpm --filter @packmein/harness exec node --test test/snapshot-image.test.ts
make check
make test
```

## Docs to update

Browser README and `docs/agents/layout.md`; B12b's "Open" lines point here; plan section 9.2.

## Risks and open questions

- A harness server that stalls a body needs a path for it; add it with the same rules as `/gated/` and `/cors/`, and test the route.
- 30 s is the owner's default for now (D166); a slow real page may need an option later.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

# C6c: Wire the byte fetcher into the Chrome capture so the Chrome route embeds resource bytes

> **Decided 2026-12-07 (D173).** A todo wires the C6a byte fetcher into `packTopFrame`. The owner chose the recommended option; the option label was not recorded.

| Field | Value |
|---|---|
| ID | `C6c` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.4 (C5a, C6a); decision D173 |
| Depends on | C5a, C5b, C6a |
| ADRs | None |
| Branch | `feat/c6c-wire-byte-fetcher` |
| PR title | `feat(cdp): embed resource bytes on the Chrome route` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Make `packTopFrame` hand a C6a byte fetcher to `pack`, so the Chrome route embeds images and `srcset` candidates as the page route does. A scorecard of the 12 harness fixtures on 2026-12-07 (main at 329745b) found that `image` and `srcset` score 0 on `resources` on the Chrome route and report `resource-unreadable`, while the page route embeds the images.

## Context

- `packages/cdp/src/driver.ts`: `captureTopFrame` and `packTopFrame`. `pack(capture.items, {...})` passes no `fetchResource`, so every resource request is unreadable.
- `packages/cdp/src/bytes.ts`: `createByteFetcher({ client, table, ... })`. It reads each body as its request ends, so it must exist before the navigation. Its `stop()` releases the spool. A spool the caller passes is the caller's; `stop()` discards only what the fetcher stored.
- [C6a](C6a-cdp-bytes-at-load.md): the fetcher and its reasons for a miss. [C6b](../ready/C6b-cdp-byte-fallbacks.md): content and network fallbacks for a miss; not this todo.
- The request table of the tab (`CaptureTab`) already watches every session, C5b's frames included.
- [C5d](../ready/C5d-frame-capture-follow-ups.md) also edits `driver.ts`. Merge whichever lands second with care.
- Fonts score 0 on both the page and Chrome routes in the same scorecard. [B12d](../ready/B12d-fonts.md) owns that, not this todo.

## Scope

**In scope:** creating the fetcher in `captureTopFrame` before `navigate`, passing its hook to `pack` as the resource fetcher, stopping it with the capture's other releases, and a Chrome test on `image` and `srcset`.

**Out of scope:** fallbacks for a missed body (C6b); fonts (B12d); the CLI route (C9b); a limit on spool memory (C9a).

## Target files

| File | Change |
|---|---|
| `packages/cdp/src/driver.ts` | create the fetcher from the tab's client and request table before `navigate`; pass its hook to `pack`; call `stop()` in the release and on every error path |
| `packages/cdp/src/driver.ts` (`PackTopFrameOptions`) | pass `limits.resourceBytes` and the caller's spool through to the fetcher |
| `packages/harness/test/cdp-capture-resources.test.ts` | (new) `image` and `srcset` fixtures through `packTopFrame` |
| `packages/cdp/README.md`, `docs/agents/layout.md` | say that the Chrome route embeds resource bytes |

## Steps

- [x] Check the dependencies: `ls docs/todos/done/C5a-*.md docs/todos/done/C5b-*.md docs/todos/done/C6a-*.md` lists all three.
- [x] Read how `captureTopFrame` returns `release` and where `packTopFrame` calls it. Decide where the fetcher lives: the capture owns it and `release` stops it.
- [x] Create the fetcher before `navigate`, so that no request ends unwatched.
- [x] Pass the fetcher's hook to `pack` under the option that the page route uses. Read `packages/core/src/options.ts` for its name.
- [x] Release the fetcher on success, on failure and on abort. Test each with a scripted session that counts spool keys left.
- [x] Run the `image` and `srcset` fixtures through `packTopFrame` in Chrome. Score them with the harness measures and compare with the page route's numbers from the scorecard.
- [x] Update the README and `layout.md`.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `image` fixture | Every image embedded; `resources` score 1; no `resource-unreadable` |
| `srcset` fixture | The chosen candidate embedded; `resources` score 1 |
| A resource over `limits.resourceBytes` | The existing `oversized` outcome; the report names it; the file is `partial` as on the page route |
| Capture fails after the fetcher read bodies | The spool holds no key afterwards |
| Caller passes a spool | `stop()` discards only the fetcher's keys |
| Aborted during the navigation | The fetcher is stopped; `ABORTED` is thrown |
| Page with no resources | No fetch; the report as before |

## Acceptance criteria

`image` and `srcset` on the Chrome route score `resources` 1 and report no `resource-unreadable`. No spool key outlives a capture. Every other fixture scores what it scored before.

## Tests

Scripted-session tests (at least 3: success, failure and abort release the fetcher) and one Chrome test file with the two fixtures. Planted fault: leave the hook out of `pack`; the `image` row fails.

## Verification

```sh
pnpm --filter @packmein/cdp exec node --test test/driver.test.ts
pnpm --filter @packmein/harness exec node --test test/cdp-capture-resources.test.ts
make check
make test
```

## Docs to update

`packages/cdp/README.md`; `docs/agents/layout.md`; plan section 9.4 (C6a row).

## Risks and open questions

- A fetcher that reads every body eagerly raises peak memory on a large page. C6a's eager budget (1 GiB) stays as the default and leaves the limit to C9a.
- A resource whose request ended before the fetcher existed cannot be read. Creating the fetcher before `navigate` removes the case for the top frame; a frame that loads late is covered by C6b's fallbacks.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-07)

### What was built

- `captureTopFrame` makes the byte fetcher before it navigates, from the tab's client and request table, with `limits.resourceBytes` and the caller's `spool` (a new `TopFrameOptions.spool`). `release()` stops it, and so does every error and abort path.
- The walk of each frame already listed the resources its records name (`resourceRequests`), but the driver dropped them. `checkedWalk` now keeps and checks them, `readChildFrames` renumbers their frames, and `src/resource-items.ts` turns them into resource records and chunks. `TopFrameCapture.items` gives the records first and these items after them, as the page route does.
- `packTopFrame` gives `pack` a spool whose release waits, stops the fetcher, and then releases the caller's spool. A failure of that cleanup is reported only when the capture itself succeeded.
- `shownAddress` is exported from `@packmein/browser`, so a record names its address without credentials. The injected bundle is unchanged.
- The fetcher's spool keys start with a NUL character, so they cannot meet the packer's keys (addresses) in a shared spool.

### Scores on the Chrome route (scorecard, one fixture at a time, before and after)

| Fixture | Before | After |
|---|---|---|
| `image` | `partial`, `resource-unreadable`, resources 0, boxes 0.67, placed 0.33 | `complete`, no loss, every score 1 |
| `srcset` | `partial`, `resource-unreadable`, resources 0, boxes 0.65, placed 0.29 | `complete`, no loss, every score 1 |
| `lazy` | `resource-unreadable` among its losses; pixels 0.9752 | that loss is gone; pixels 0.9521 (it still fails on style and boxes, as before) |
| `frames`, `stylesheet`, `font`, `text`, `state` | as recorded 2026-12-07 | unchanged |

### Deviations

- The todo says to pass the fetcher's hook to `pack`. `pack` has no such option: the page route yields resource items after its records, so the Chrome route does the same.
- A resource request found in a frame is fetched like the top frame's. The todo names the top frame only.
- Tests: 7 unit cases for the items, 3 scripted captures that fail or abort after a body was read, and 6 Chrome cases in `cdp-capture-resources.test.ts`. The todo asks for a scripted success case. The success path is covered by the Chrome case with a caller spool only, which Bun skips.
- `collect` in the harness helpers drops chunks, and `cdp-scroll.test.ts` uses it, because `items` now carries them.

### Reviews

- Opus round 1 (source). Fixed: the fetcher's keys could meet the packer's in a shared spool; an address that one frame showed loaded and another not stayed failed; items read after `release` marked every image failed; `release` hid its failures.
- Opus round 2 (independent). Fixed: `pack` released the caller's spool while the fetcher still wrote to it; a release error could replace the capture's own; the fetcher's stream order was checked less strictly than the page route's.
- Readability: a fresh Opus subagent given the diff and the skill; its findings are in their own commit.
- Prose: drafted with the writing rules and reviewed with `writing-review` as a self-review, not an independent one.

### Checks

Locally: `pnpm run check-code`; the whole core, browser and cdp suites (1,417 cases); and the Chrome files `cdp-capture-resources`, `cdp-capture-text`, `cdp-capture-frames`, `cdp-scroll` and `cdp-bytes`, one at a time. The sharded GitHub run, Bun included, is the gate and is named in the PR. No changeset (D23).

### Open

- Two frames may give one handle to two addresses that differ only by credentials or `data:` heads. The second frame then points at the first one's bytes.
- No running `totalBytes` guard as on the page route: `pack` checks at the end. Each loaded body sits in the fetcher's spool and again in the packer's, until C9a.
- The table finds a request by a linear scan per address (`byUrl`); a page with tens of thousands of addresses is slow.
- The fetcher goes on reading loads that end while `pack` runs.
- An image whose `loadingFinished` has not arrived when its item is asked for is `failed`; C6b may rescue it.
- `lazy` pixels fell from 0.9752 to 0.9521 now that its images are embedded: owner question below.

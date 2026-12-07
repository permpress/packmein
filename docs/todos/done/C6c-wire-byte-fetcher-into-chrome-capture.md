# C6c: Wire the byte fetcher into the Chrome capture so the Chrome route embeds resource bytes

> **Decided 2026-12-07 (D173).** A todo wires the C6a byte fetcher into `packTopFrame`. The owner chose the recommended option; the option label was not recorded.

| Field | Value |
|---|---|
| ID | `C6c` |
| Status | `ongoing` |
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
- [C6a](../done/C6a-cdp-bytes-at-load.md): the fetcher and its reasons for a miss. [C6b](C6b-cdp-byte-fallbacks.md): content and network fallbacks for a miss; not this todo.
- The request table of the tab (`CaptureTab`) already watches every session, C5b's frames included.
- [C5d](C5d-frame-capture-follow-ups.md) also edits `driver.ts`. Merge whichever lands second with care.
- Fonts score 0 on both the page and Chrome routes in the same scorecard. [B12d](B12d-fonts.md) owns that, not this todo.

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

- [ ] Check the dependencies: `ls docs/todos/done/C5a-*.md docs/todos/done/C5b-*.md docs/todos/done/C6a-*.md` lists all three.
- [ ] Read how `captureTopFrame` returns `release` and where `packTopFrame` calls it. Decide where the fetcher lives: the capture owns it and `release` stops it.
- [ ] Create the fetcher before `navigate`, so that no request ends unwatched.
- [ ] Pass the fetcher's hook to `pack` under the option that the page route uses. Read `packages/core/src/options.ts` for its name.
- [ ] Release the fetcher on success, on failure and on abort. Test each with a scripted session that counts spool keys left.
- [ ] Run the `image` and `srcset` fixtures through `packTopFrame` in Chrome. Score them with the harness measures and compare with the page route's numbers from the scorecard.
- [ ] Update the README and `layout.md`.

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

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

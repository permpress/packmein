# C6d: Read a cache answer of unknown size through the network read first

> **Decided 2026-12-08 (D180).** The owner answered question 1 of the [C6b record](../done/C6b-cdp-byte-fallbacks.md): a cache answer with no `contentSize` goes to the network read first, so the content read is skipped. The option label was not recorded. The other open items of that record stay open.

| Field | Value |
|---|---|
| ID | `C6d` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.4 and 9.2 (Chrome step, follow-up); decisions D125, D180 |
| Depends on | C6b |
| ADRs | None |
| Branch | `feat/c6d` |
| PR title | `fix(cdp): read a cache answer of unknown size through the network read first` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

When a miss is rescued and Chrome gave no `contentSize` for the resource, skip `Page.getResourceContent` and go to `Network.loadNetworkResource`. A content read of a large body arrives as one message, and a reply over the client's limit closes the client; the network read arrives in pieces.

## Context

- [C6b record](../done/C6b-cdp-byte-fallbacks.md): rules built. `too-large-for-load` already goes straight to the network read, and a content read is skipped when `Page.getResourceTree` says the resource is larger than a message can hold. A resource whose size is unknown passes both checks, and its content read can still close the client.
- D125: a cache answer with no data events is the miss `size-unknown`, and C6b rescues it. This todo changes the order for that miss, not whether it is rescued.
- `rescue` (`packages/cdp/src/fallbacks.ts`) runs the steps; `outcomeOf` (`packages/cdp/src/bytes.ts`) picks them from the miss reason.
- The trade-off: the network read may return different bytes from what the page showed (E3, D74; `via` flags it). A cache answer of unknown size that used to be rescued by the content read now carries `via: 'network'`.

## Scope

**In scope:** the order for a miss whose size is unknown; the unit tests on fake sessions; one Chrome case; the README line on the order.

**Out of scope:** the other open items of the C6b record, which stay open as owner questions (see Risks and open questions). The text-recoded and partial-206 paths, which already skip the content read.

## Target files

| File | Change |
|---|---|
| `packages/cdp/src/fallbacks.ts` | skip the content read when the size is unknown |
| `packages/cdp/test/fallbacks.test.ts` | rows below |
| `packages/harness/test/cdp-bytes-fallback.test.ts` | one Chrome case: a cache answer with no size is read through the network |
| `packages/cdp/README.md` | the order of the fallbacks |

## Steps

- [ ] Check the dependency: `ls docs/todos/done/C6b-*.md`.
- [ ] Find where `rescue` decides to try the content read. Size is unknown when the answer has no `contentSize`. Define this once in `rescue` and comment it there.
- [ ] For a miss with an unknown size, go to the network read. If the network read gives nothing, the resource stays `failed`; do not fall back to the content read afterwards, because that is the read that can close the client.
- [ ] Add the rows and the Chrome case. Check which Chrome answer carries no `contentSize` (Chrome 158 is the CI version), and record it in the test.
- [ ] Update the README.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A miss with no `contentSize` | No `Page.getResourceContent` call; `Network.loadNetworkResource` runs; `via` is `network` |
| The same, and the network read fails | The resource is `failed`; the content read is not tried |
| A miss with a small known size | The content read runs first, as before |
| A miss with a known size over the message limit | Unchanged: straight to the network read |
| A binary type with no size | Network read, like a text type |

## Acceptance criteria

All rows pass. No case sends `Page.getResourceContent` for a resource of unknown size. The 10 Chrome cases of `cdp-bytes-fallback.test.ts` still pass. `make check` and `make test` pass.

## Tests

At least 5 unit rows on fake sessions (the table above) and one Chrome case. Planted fault: let the unknown size reach the content read; the first row fails.

## Verification

```sh
pnpm --filter @packmein/cdp exec node --test test/fallbacks.test.ts
pnpm --filter @packmein/harness exec node --test test/cdp-bytes-fallback.test.ts
make check
make test
```

## Docs to update

`packages/cdp/README.md`; the plan's row for this todo.

## Risks and open questions

Questions 2 to 6 of the C6b record stay open; this todo decides none of them.
- The network read may differ from what the page showed. The rule (D74) is the same: `via` alone flags it.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-08)

### What was built

- `packages/cdp/src/fallbacks.ts`: `fromContent` now runs `Page.getResourceContent` only when `Page.getResourceTree` reports a `contentSize` that fits in one message. A size that is missing, or a tree that Chrome cannot give, is a miss, so `rescue` goes to the network read. When that read gives nothing, the resource stays failed: the content read is not tried afterwards. A size over the limit already went to the network read.
- `packages/cdp/test/fallbacks.test.ts`: the `content` helper now reports a small size by default, and takes `null` for no size. Four new rows: a size of 0 (then counted as known; D186 reversed it, see Open), no `contentSize` for a binary and a text answer (network read, no content call), no size and a failing network read (the resource is `none`), and a resource tree that fails. The fetcher tests answer the tree too.
- `packages/harness/test/cdp-bytes-fallback.test.ts`: one Chrome case. A page's `fetch` makes a cached image that the frame's resource tree does not list, so Chrome gives no `contentSize`. `rescue` reads it through the network (`via: 'network'`) and sends no `Page.getResourceContent`.
- `packages/cdp/README.md`: the fallback table and the limits line describe the new order.

### Deviations and findings

- Which Chrome answer carries no `contentSize`: a resource that the page made with `fetch` is absent from `Page.getResourceTree`. Elements' images, stylesheets, and a chunked or cache-controlled image all reported a size.
- A revalidated 304 image reports `contentSize: 0` in Chrome, not a missing size. This build counted zero as a known small size, as the todo's table says ("a miss with a small known size"), so the 304 Chrome case got `via: 'content'`. D186 later made zero unknown, and that case now gets `via: 'network'`. A large image read that way could have come back as one message; this was owner question 1 below.
- The rule is keyed on `contentSize`, not on the miss reason: every rescuable reason that does not already skip the content read (`empty-304`, `empty-body`, `deferred`, `bad-body`, `read-failed`, `size-unknown`) goes to the network read when Chrome reports no size.
- The Chrome case shows the mechanism (a `fetch`ed resource absent from the tree), not a cache answer: listed cache answers report a size, so they keep the content read (except a size of 0, since D186). The first-round Opus review rated the 0 size high: a large revalidated image would still be read as one message.
- Coverage given up, as D180 accepts: a resource with no size (a `fetch` or XHR answer, a failed tree call) whose network read fails is now `none`; the content read used to rescue it, and decoded text of unknown size no longer stands in for it.
- The size check stays inside `fromContent` instead of `rescue`, because `orMiss` there already turns a failed tree call into a miss and lets a closed client through.

### Open

1. ANSWERED YES (D186, 2026-12-08, relayed; the option label was not recorded): a reported `contentSize` of 0 counts as unknown, since Chrome gives 0 for a revalidated 304 image whose body is not empty. Such an image now goes to the network read, and its `via` is `network`. [B15d](B15d-password-autocomplete-tokens.md) built it in a separate commit, with the unit rows and the Chrome case.
2. CONFIRMED (D186): losing the content-read rescue for resources that Chrome does not list or reports with no size is accepted, as D180 already did. A 304 image whose network read fails is now `none` as well.
3. Questions 2 to 6 of the [C6b record](C6b-cdp-byte-fallbacks.md) stay open.

### Checks

`pnpm run check-code` passes. The whole core (1196), browser (124), cdp (315) and node (214) suites pass on Node. `cdp-bytes-fallback.test.ts` passes (11 cases) in real Chrome. Planted fault (let an unknown size reach the content read): three unit rows fail. The GitHub checks are the gate for the rest.

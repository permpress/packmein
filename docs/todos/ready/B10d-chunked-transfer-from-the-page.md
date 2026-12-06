# B10d: Hand the output out of a page one chunk per evaluate

| Field | Value |
|---|---|
| ID | `B10d` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1 and 9.2 (follow-up to row 10); decisions D18 and D55 |
| Depends on | B10 |
| ADRs | None |
| Branch | `feat/b10d-chunked-transfer` |
| PR title | `feat(browser): hand out the file of a page one chunk per evaluate` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Keep every message that leaves a page under the 31 MiB that [E6](../../research/capture-engine/browser-run-experiments.md) measured. [B10](../done/B10-page-walker-and-bundle.md) built `run` so that it returns all base64 chunks in one evaluate result, so a file of about 30 MiB or more passes the limit. The owner chose 'Smaller chunks per evaluate (Recommended)' on 2026-12-05 (D55). The page now keeps the finished file, and the caller fetches it in fixed chunks, one evaluate for each, and joins them.

## Context

- [B10's Implementation Record](../done/B10-page-walker-and-bundle.md): `run` returns `{ chunks: string[], report }`, each chunk at most 8 MiB of raw bytes, all in one result. The "Chunks do not bound the message" item is the one this todo closes.
- `packages/browser/src/inject.ts`: `CHUNK_RAW_BYTES`, `base64Of` and the `run` method of the injected object.
- D18: binary data moves in separate small chunks. D55 fixes the size: 8 MiB raw, about 10.7 MiB of base64 text, a quarter of the limit.
- [C10](C10-chrome-verification-of-large-output.md) moves a large skeleton into Chrome in bounded pieces. This todo is its counterpart for output that leaves a page.
- [C5a](../done/C5a-cdp-capture-driver.md) reads the result of `run`; it adapts to the new shape, as its risks section says.

## Scope

**In scope:** `run` keeps the packed file in the page and returns the report with a chunk count and a byte length; a method that returns one chunk by index; a method that frees the file; the fixed chunk size as one exported constant; the caller-side join in the harness helper that tests use; README and tests.

**Out of scope:** the Chrome host's own reader (C5a uses these methods); a stream-returning variant; compressing the chunks; any change to what `pack` produces; the in-page `snapshot` result for a page's own script, which stays bytes in memory.

## Target files

| File | Change |
|---|---|
| `packages/browser/src/inject.ts` | `run` returns `{ report, chunkCount, byteLength }` and keeps the bytes in the hook's closure; `chunk(index)` returns the base64 text of one slice; `release()` drops the bytes; `CHUNK_RAW_BYTES` stays 8 MiB (3 x 2,796,202) |
| `packages/browser/src/snapshot.ts` | where `run` reads `snapshot`'s result, adapt to the held bytes; `snapshot` itself still returns `{ bytes, report }` to a page's own script |
| `packages/browser/src/generated/injected.ts` | rebuilt with `pnpm --filter @packmein/browser bundle` |
| `packages/harness/src/in-chrome.ts` | a helper that runs `run`, then calls `chunk` once per index and joins the pieces, and calls `release` in a `finally` |
| `packages/browser/test/bundle.test.ts`, `packages/harness/test/snapshot-chunks.test.ts` | (new, extended) |
| `packages/browser/README.md`, `docs/agents/layout.md` | say how the file leaves the page |

## Steps

- [ ] Write the `chunk` and `release` methods, and keep the held bytes out of the page's reach (the closure, not a property of `window`).
- [ ] Change `run` to return the report with the count and length; test that no single evaluate result holds more than one chunk.
- [ ] Write the harness helper, and move the existing tests that read `chunks` onto it.
- [ ] Rebuild the bundle and commit it.
- [ ] Add the tests below, and update the README.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A file of 0 bytes (cannot occur: a document is not empty) | `chunkCount` 1 with an empty chunk, or the call refuses; the test pins which |
| A file of exactly 8 MiB, and of 8 MiB plus 1 byte | One chunk, then two chunks; the last chunk is padded, the earlier ones are not |
| A file of 30 MiB and one of 64 MiB (a fixture built in the page) | No evaluate result is larger than 11 MiB of text; the joined bytes equal the file |
| `chunk(index)` with an index of -1, 1.5, `NaN`, a string or `chunkCount` | `INVALID_INPUT`; the held bytes stay |
| `chunk` called before `run`, and after `release` | `INVALID_INPUT` naming the state |
| `run` called twice | The second call frees the first file and holds the new one |
| `release` called twice | No error |
| The caller stops after three chunks | The `finally` calls `release`; a later `chunk` fails |
| A page that replaced `Array.prototype.slice`, `TextDecoder` or `atob` before the bundle ran | The chunks still equal the file (the hook's saved functions are used) |
| A chunk joined out of order | The harness test shows the file's hash differs, so the order is part of the contract |

## Acceptance criteria

No evaluate result exceeds one chunk of base64 text plus the report. The joined bytes of a 64 MiB file equal the packed file by SHA-256. A page cannot read or change the held bytes. `make ci` passes.

## Tests

Browser unit tests for the index rules (at least 8). Harness tests in Chrome for the sizes in the table, with the largest evaluate result measured and asserted. Planted fault: return two chunks per evaluate and show the size assertion fail.

## Verification

```sh
node --test packages/harness/test/snapshot-chunks.test.ts packages/browser/test/bundle.test.ts
make ci
```

## Docs to update

Plan section 9.2 (the B10d row); `packages/browser/README.md`; `docs/agents/layout.md`; [C5a](../done/C5a-cdp-capture-driver.md)'s note on B10's hand-off shape.

## Risks and open questions

- **Memory.** The page holds the file and, while `chunk` runs, one slice of base64 text. For a 200 MiB file that is a few hundred MiB in the page; [E4](../../research/capture-engine/large-page-memory.md) is the reference. Measure it in the PR.
- **A page's own `snapshot` call** still holds the bytes it returns. This todo changes only the route that crosses an evaluate boundary.
- **Chunk size.** 8 MiB is the owner's accepted suggestion (D55). A smaller size means more round trips; the PR records the time for a 64 MiB file.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

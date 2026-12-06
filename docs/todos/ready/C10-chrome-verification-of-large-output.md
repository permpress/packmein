# C10: Verify large output in Chrome without sending one huge message

> **Decided 2026-12-06 (D128, D131).** The owner chose 'C10/C13 measure it (Recommended)' for the memory of C6a's 24 MiB image, and 'Keep until C10/C13 (Recommended)' for C5a's limits of 128 Mi characters per read and 32 MiB per message. This todo measures both.

> **Decided 2026-12-05 (D78).** The owner chose 'No, design A only (Recommended)': no whole-bytes check of the final output is added. Chrome verifies the skeleton in pieces, as D20 decided, and nothing more.

| Field | Value |
|---|---|
| ID | `C10` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.2, 9.1 (E8, D20) and 9.4 (row C10) |
| Depends on | C5a |
| ADRs | None |
| Branch | `feat/c10-chrome-verification-large` |
| PR title | `feat(cdp): verify large skeletons in Chrome in bounded pieces` |
| Size | M (planned 300 lines with tests) |
| PR | — |

## Goal

Replace the temporary 32 MiB refusal of C5a with a verifier that handles the largest skeleton the limits allow, by moving the text to Chrome in bounded pieces and checking its length before decoding. D20 says the packer verifies a skeleton in which each binary is a token (design A), so the skeleton stays small next to the output. This todo enforces and tests "small", and sends nothing near E8's failure sizes in one message.

## Context

- [E8](../../research/capture-engine/skeleton-verification.md), "Whole bytes verified in Chrome up to 500 MiB": the whole output was verified in Chrome in 9 s at 500 MiB by a page that fetched the bytes from a loopback server; "one message of 100 MiB or more hung the driver"; chunks of 4 MiB by `Runtime.evaluate` worked at 200 MiB (4.9 s, Node 331 MiB, Chrome 2,083 MiB); "a text over 512 MiB cannot be decoded: the page's `TextDecoder` returned an empty string without an error". Opinion in E8: "a length check before decoding, since decoding past the limit does not fail by itself".
- E8 recommendation: design A, four hardening changes (done in B9a to B9e). "A mix is the alternative worth keeping: A always, and a whole-bytes pass on routes that drive Chrome, up to a proposed cap (64 MiB would stay under the 96 MiB where one message worked)". The owner chose design A (D20); the packer does not verify the final bytes. Whether the Chrome route adds the whole-bytes second pass is **not decided**. This todo does not build it.
- `packages/core/src/limits.ts`: `MAX_SKELETON_LENGTH = 2 ** 27` (128 MiB). `packages/browser/src/verify.ts`: `verifyWith(parse)` takes a parse function that may run elsewhere. `docs/agents/commands.md`: the hostile cases run through the packer.
- C5a's Chrome verifier sends the whole text in one `Runtime.evaluate` and refuses over 32 MiB.

## Scope

**In scope:** a chunked transfer of the skeleton text to a page. A length check on both sides before decoding. A parse in Chrome with `parseTree`. Memory and time at 10, 32, 64 and 128 MiB of skeleton. Tests with oversized and malformed input.

**Out of scope:** the whole-bytes second line (decided against, D78); a loopback-fetch route (E8's fastest, rejected for now because it adds a server); the in-page route; Workers (messages of 8 MiB or less; the same chunking applies but is the Workers step's to test).

## Target files

| File | Change |
|---|---|
| `packages/cdp/src/verifier.ts` | replace the single-message parse with the chunked one; keep the `chromeVerifier` signature |
| `packages/cdp/src/transfer.ts` | (new) `sendText(session, text, { chunkChars })` and the length handshake |
| `packages/cdp/test/transfer.test.ts` | (new) fake-connection tests of the framing |
| `packages/harness/test/cdp-verify-large.test.ts` | (new) real Chrome at the sizes above |

## Steps

- [ ] The verifier page: a new `about:blank` target in its own context with `javascript` off for the page's own scripts, closed after each verification (C5a). Never the captured page.
- [ ] Transfer: encode the skeleton as UTF-8 bytes once on the host (the verifier receives bytes from `pack`). Send them in chunks of 3 MiB of raw bytes (about 4 MiB as base64; E8 tested 4 MiB chunks; proposed default) as base64 strings through `Runtime.callFunctionOn` into an array in the isolated world under a random name, in order, each call carrying the chunk's index and expected total.
- [ ] Before decoding, the page compares the byte length it assembled with the length the host sent, and refuses over `MAX_SKELETON_LENGTH` and over 512 MiB of characters (V8's string limit; `TextDecoder` returns an empty string past it). A mismatch fails closed with a named error and no verdict.
- [ ] Decode strictly as UTF-8 (`fatal: true`), parse with `parseTree`, and return the parsed tree for `matchTrees` in the host. A tree of 100,000 nodes goes back as JSON in slices of at most 4 MiB, as the walk does in C5a. E8's "tree returned by value" case took 66 s at 200 MiB of nodes, so measure it here.
- [ ] The host never sends more than 4 MiB in one message (3 MiB raw as base64). Test with a connection that counts message size and fails above 8 MiB.
- [ ] Measure and record: time, host peak memory, Chrome peak memory at 10, 32, 64 and 128 MiB of skeleton. Compare with E8's table; say where they differ and why.
- [ ] A skeleton over the limit is `INVALID_INPUT` before any transfer starts.
- [ ] Keep C5a's tests green; remove its 32 MiB refusal and its test, replacing both.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A 1 KiB skeleton | One chunk; same verdict as before this todo |
| A 4 MiB skeleton exactly, and 4 MiB plus 1 byte | One chunk; two chunks |
| A 64 MiB skeleton | Verified; no message over 8 MiB; time and memory recorded |
| A skeleton at `MAX_SKELETON_LENGTH` plus 1 | `INVALID_INPUT`; nothing sent |
| A chunk lost or repeated (fake connection) | The length check fails closed; no verdict |
| The page crashes mid-transfer | The error is a named failure; the capture does not hang (the capture's deadline ends it) |
| Invalid UTF-8 | The `encoding` failure of `verifyWith`, not a throw from the page |
| The text decodes past 512 MiB of characters (a planted case on a fake page) | Refused by the length check, never an empty-string verdict |
| An abort during transfer | Stops; the array in the page is released |
| Two verifications in one Chrome | Separate arrays under separate random names |
| The hostile cases of B9e | Same verdicts as with the single-message verifier |

## Acceptance criteria

All hostile cases keep their verdicts. The verifier checks a 128 MiB skeleton with no message over 8 MiB. Record the measurements in the pull request and in `packages/cdp/README.md`. The 32 MiB refusal of C5a is gone. Nothing can produce a verdict from a truncated or empty parse.

## Tests

`packages/cdp/test/transfer.test.ts` (at least 7 cases) and `packages/harness/test/cdp-verify-large.test.ts` (at least 5 cases; the 128 MiB one takes a minute, so it sits behind the same `BROWSER_TEST` options as the large pack test). Planted fault: skip the length check, then feed a chunk too few, and show that the test fails with a wrong verdict instead of an error.

## Verification

```sh
pnpm --filter @packmein/cdp exec node --test test/transfer.test.ts
node --test packages/harness/test/cdp-verify-large.test.ts
node --test packages/harness/test/hostile.test.ts
make ci
```

## Docs to update

`packages/cdp/README.md` (limits and measured numbers), plan section 5.2 (the paragraph that says the Chrome and Workers steps "must show" this route), plan section 9.4.

## Risks and open questions

1. **A whole-bytes second pass: decided against (D78).** E8's mix option adds a check of the final bytes up to a cap, as a guard against bugs in the token replacer. It costs a second transfer, up to 64 MiB at the cap E8 suggested. The owner chose design A only, as D20 did.
2. **Skeleton size.** If tokens keep the skeleton small, 128 MiB is far above any real value, and the large cases are only a guard. A real page's skeleton size is a measurement for C13.
3. **Chrome memory.** E8 saw 7 times the output in Chrome at 200 MiB. The skeleton here is smaller than the output; the measurement says by how much.
4. **Bun and Node 26.** The transfer is plain JSON over the same connection; C12 runs it on both.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

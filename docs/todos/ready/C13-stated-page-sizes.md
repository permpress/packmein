# C13: Capture pages at the stated sizes, verify the output in Chrome, and measure

> **Decided 2026-12-06 (D128, D131).** The owner chose 'C10/C13 measure it (Recommended)' for the memory of C6a's 24 MiB image, and 'Keep until C10/C13 (Recommended)' for C5a's limits of 128 Mi characters per read and 32 MiB per message. C13 measures them on real pages. C13 also decides whether to read a charset from `meta` and `@charset` (D122).

| Field | Value |
|---|---|
| ID | `C13` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.2, 8 (gate: "stated page sizes verified in Chrome"), 9.1 (E4, E8; D25, D29) and 9.4 (row C13) |
| Depends on | C10, C9b |
| ADRs | None |
| Branch | `test/c13-stated-page-sizes` |
| PR title | `test(node): capture pages at the stated limits and verify them in Chrome` |
| Size | M (planned 300 lines for the generator and tests, plus a results page; the full-size runs are manual) |
| PR | — |

## Goal

Show, with numbers, that the route captures and verifies pages at the sizes the plan states, and refuses pages beyond them with the stated error. Record the host's and Chrome's peak memory and time. This todo meets the gate clause "stated page sizes verified in Chrome". Its measurements decide whether the Chrome route overrides the defaults of D25 and D29.

## Context

- Plan section 8: "stated page sizes verified in Chrome". The stated sizes are the limits in section 5.3 and decisions D25 and D29. They are 100,000 nodes, 1 MiB per text node or stylesheet, 25 MiB per resource (`resourceBytes`), 200 MiB embedded in all (`totalBytes`, D26) and frame depth 8. E4 adds a 4 MiB attribute and E8 an output range up to 500 MiB.
- D25: "One set of limits on every route as the default; the Chrome step overrides it per route." D29: the 25 MiB and 200 MiB numbers are "provisional until the Chrome step measures real pages".
- [E4](../../research/capture-engine/large-page-memory.md): a spooling packer reached 200 MiB; peak memory tables for Node and Bun; the node count sets the memory floor. [E8](../../research/capture-engine/skeleton-verification.md): 200 MiB verified in Chrome in 3.9 s with Node at 199 MiB and Chrome at 2.1 GiB; 500 MiB worked; 600 MiB cannot be decoded.
- `packages/harness/src/cost.ts`: `measured` records time and peak memory of a child process. `packages/harness/src/assets.ts`: draws fixture images with code.
- C9a (file spool), C10 (chunked verification).

## Scope

**In scope:** a generator of pages at and just beyond each limit, served by the fixture server; tests that capture each through `capture()` and check the file; measurements on Node 24 and Bun; two captures at once; a results page; a proposal for per-route limits.

**Out of scope:** changing the default constants (the owner decides after reading the numbers); Workers sizes; real pages (C14); the whole-bytes verification option (C10's open question).

## Target files

| File | Change |
|---|---|
| `packages/harness/src/large-pages.ts` | (new) `largePage(kind, size)`: many nodes, one huge text, one huge stylesheet, one large attribute, one large image, many images, deep frames |
| `packages/harness/src/server.ts` | serve generated pages on a route that takes `kind` and `size` |
| `packages/harness/test/route-sizes.test.ts` | (new) the cases below at 1/10 scale in CI; full scale with an environment switch |
| `docs/research/capture-engine/chrome-route-sizes.md` | (new) results page with the tables and versions |
| `docs/research/capture-engine/README.md` | link the page |

## Steps

- [ ] Generator cases:
  - **nodes** 100,000 and 100,001.
  - **text** one node of 1 MiB and 1 MiB plus 1 code unit.
  - **stylesheet** of 1 MiB (dropped by D24 until the styles todo.
  - Test it on the page walker's `style` rule as it stands).
  - **attribute** 4 MiB and over.
  - **one resource** 25 MiB and 25 MiB plus 1 byte.
  - **embedded total** 200 MiB made of 8 images of 25 MiB, and 201 MiB.
  - **frame depth** 8 and 9.
  - **many small** 1,536 images of 100 KiB (E8's case).
- [ ] For each case: capture, then check the file with the offline check, and with the harness's size comparison; refused cases must give `INVALID_INPUT` naming the limit (or a `oversized` resource entry for a resource over `resourceBytes`, as D26 says) and release nothing.
- [ ] Measure in a fresh process per case with `measured`: time; host peak resident size on Node 24 and Bun; Chrome's peak (sum of its processes, sampled every 150 ms as E8 did); the largest message sent; the skeleton size.
- [ ] CI scale: one tenth of each size, so a laptop and CI finish in a few minutes. Full scale runs with `PACKMEIN_FULL_SIZES=1` (a test-only switch the test file reads; not a product option) and its numbers go in the results page with the machine's description and load.
- [ ] Two captures at once of the 100 MiB case: both pass; peak host memory recorded (concurrency was untested in E8).
- [ ] The results page: tables per case, Node against Bun, E4's and E8's numbers beside ours, what differed and why, and what was not tested.
- [ ] Proposal section: per-route defaults for `limits` that the data supports, each with its evidence, for the owner to accept or reject. Do not change `limits.ts` here.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| 100,000 nodes, then 100,001 | Pass; then `INVALID_INPUT` naming `nodes` |
| One text node of 1 MiB, then one code unit more | Pass; then `INVALID_INPUT` naming the text limit |
| One image of exactly 25 MiB, then 25 MiB plus 1 byte | Embedded; then an `oversized` entry and a `partial` file |
| Eight 25 MiB images (200 MiB), then 201 MiB | Pass; then `INVALID_INPUT` (D26: `totalBytes` bounds embedded bytes) |
| Frame depth 8, then 9 | Pass; the ninth frame is `frame-unreadable` |
| 1,536 images of 100 KiB | Pass; time and memory recorded; the request table does not stop short |
| A 13 MiB image used 16 times | Counted 16 times for `totalBytes` (D26), 208 MiB, so refused with `INVALID_INPUT` |
| A skeleton near its limit | Verified in chunks (C10); no message over 8 MiB |
| Two 100 MiB captures at once | Both pass; no leaked processes or folders |
| Bun on every case | Same result as Node, or the difference in the table |
| A page whose size grows while the capture runs | The walk is one copy; resources already read stand; no hang |

## Acceptance criteria

Each stated limit has a pass at the limit and a named refusal beyond it, on Node and on Bun. The results page holds the measurements, the machine and the versions, and says which cases ran at full size. Nothing leaks.

## Tests

At least 12 cases at one-tenth scale in the default run. The full-scale run is manual and recorded. Planted fault: make the route skip the node-count check, and show that the 100,001-node case fails.

## Verification

```sh
node --test packages/harness/test/route-sizes.test.ts
PACKMEIN_FULL_SIZES=1 node --test packages/harness/test/route-sizes.test.ts   # manual, minutes
make ci
```

## Docs to update

The results page, `docs/research/capture-engine/README.md`, `docs/agents/commands.md` (the test and its switch), plan section 9.1 (a C13 result paragraph), plan section 9.4.

## Risks and open questions

1. **Per-route limits.** D25 says the Chrome step overrides the defaults per route once measured; D29 calls the byte limits provisional. Changing the numbers is the owner's decision, so this todo only proposes.
2. **A loaded machine.** E4 and E8 ran with load averages above 100 and call their times rough. The results page records the load; CI numbers are the more stable ones.
3. **Disk.** A 200 MiB page uses disk for the spool and the output. CI's disk is ample; a laptop's `tmpfs` may not be.
4. **Chrome's memory.** E8 saw 2.1 GiB for 200 MiB. A CI runner has 7 GiB; two captures at once may fail there. The test says so rather than shrinking the case.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

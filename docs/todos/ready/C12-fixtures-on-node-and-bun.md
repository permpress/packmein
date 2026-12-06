# C12: Run the fixtures on Node 24, Node 26 and Bun, with nested cross-origin frames

> **Decided 2026-12-05 (D76).** The owner chose 'Separate job (Recommended)': the Node 26 run is its own CI job, not a matrix entry. How Bun scores stays open.

| Field | Value |
|---|---|
| ID | `C12` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 6, 7.2, 8 (gate row) and 9.4 (row C12) |
| Depends on | C11b |
| ADRs | None |
| Branch | `test/c12-fixtures-on-node-and-bun` |
| PR title | `test(node): run every fixture through the route on Node 24, Node 26 and Bun` |
| Size | M (planned 300 lines plus a CI job; the unknown is what Bun cannot run) |
| PR | — |

## Goal

Meet the first clause of the step's gate: "Fixtures on Node 24, 26 and Bun with nested cross-origin frames". Each runtime captures every fixture, the saved files score the same, and each file meets the `chrome` expectation in its `fixture.json`. Record anything Bun or Node 26 cannot run as a limit, with its reason.

## Context

- Plan section 6: runtimes "Node 24 or later, Bun". Section 8 gate for this step. Section 7.2: test fixtures must pass every row, with thresholds at their strict values.
- `docs/agents/commands.md`: "Bun skips the tests that start Chrome, except one in `chrome.test.ts`"; `.nvmrc` pins Node 24 as the oldest major; `.bun-version` pins Bun 1.4.4; CI's `test` job runs on `ubuntu-24.04` with a 30 minute limit. Node 26 is not in CI today. As of December 2026 Node 26 should be in long-term support (our reading of the release schedule); confirm that `actions/setup-node` accepts it before relying on it.
- `packages/harness/fixtures/frames/`: A in B in A, the nested cross-origin page. The fixture server serves two origins.
- C9b's `capture()` and C11b's command. The scoring uses the harness measures (`checkOffline`, `compare`, boxes, pixels, state, size), which start Chrome through `chrome.ts` and, for other engines, Playwright.
- [E3](../../research/capture-engine/byte-retrieval.md) and [E4](../../research/capture-engine/large-page-memory.md) ran on Node 24 and Bun 1.4; E4 saw different memory on Bun for the same pages (a tree stayed 175 MiB against 68 MiB for "many 200").

## Scope

**In scope:** a capture script that each runtime runs; a scorer that runs on Node and reads what each runtime wrote; a fixture `frames-deep` (four levels, alternating origins, plus a sandboxed branch); a CI job for Node 26; a record of runtime differences; the per-runtime time and peak memory of the capture.

**Out of scope:** real pages (C14); the large sizes (C13); Windows; Firefox and WebKit (they check saved files, not the route).

## Target files

| File | Change |
|---|---|
| `packages/harness/src/capture-fixtures.ts` | (new) the script every runtime runs: serves the fixtures, captures each through `capture()`, writes files and reports to a folder it is given |
| `packages/harness/test/route-fixtures.test.ts` | (new) runs the script under the current runtime, then scores its output |
| `packages/harness/test/route-fixtures-bun.test.ts` | (new, if needed) Node spawns `bun` on the script and scores what Bun wrote |
| `packages/harness/fixtures/frames-deep/` | (new) `page.html` and frames, `saved.html`, `fixture.json` |
| `.github/workflows/ci.yml` | a job that installs Node 26 and runs `route-fixtures.test.ts`; same pins and permissions as the other jobs |
| `.github/workflows/actions.lock` | regenerated if a new action reference is added (`gh actions-lock`) |
| `docs/agents/commands.md`, `docs/agents/ci-and-release.md` | the new test, the new job, the Bun section |
| `knip.json` | add `packages/harness/src/capture-fixtures.ts` to the entries (it is spawned, not imported) |
| `Makefile` | a target if the route test is split from `make test` |

## Steps

- [ ] Write `capture-fixtures.ts` so that the same file runs under `node`, `bun` and Node 26 with no flags: it takes an output folder and a list of fixtures, uses `allowPrivateNetwork: true` (loopback fixtures; the test says so), and writes `<fixture>.html` and `<fixture>.report.json`.
- [ ] The scorer reads each folder: `checkOffline` finds nothing; text, resources, boxes, pixels, state and size at the fixture thresholds; the report matches `routes.chrome` (`losses`, `resources`); `status` follows the expectation.
- [ ] Add `frames-deep`: A in B in A in B, a sandboxed frame without scripts, and a `srcdoc` frame inside the second; the `chrome` expectation lists all texts and no loss.
- [ ] Run under Node 24 (CI's pinned), Node 26 (new job) and Bun. For Bun, find out what fails: record the first error of each failing piece (capture, spawn of Chrome over pipes, WebSocket, proxy, `net.BlockList`, `dns.lookup`, `crypto.subtle`). If the harness scorer cannot run on Bun (as `commands.md` says today), Bun runs only the capture script and Node scores the result.
- [ ] Bun's message ceiling (D101, 2026-12-06, 'Measure it in C12 (Recommended)'): C2b measured a 40 MiB message from a fake server and from real Chrome on Bun 1.4.4. Using the fake WebSocket server of `packages/node/test`, send text messages of 48, 64, 96, 128 and 256 MiB to Bun's built-in `WebSocket` and record the largest that arrives whole and the error or close code of the first that does not. Record the Bun version. Then check that the default of `maxMessageBytes` (96 MiB) in `@packmein/node` does not exceed what Bun delivers, or write the lower number into the README and the default's comment. No code outside the test changes unless the ceiling is below the default.
- [ ] Compare across runtimes: score equality is required; byte equality of the saved file is checked and, if it differs, the difference is explained (nonce-bearing tokens are replaced before writing, so equality is expected unless timing changes what loads).
- [ ] Record time and peak memory per runtime for the `frames-deep` capture using the harness's `measured` helper (a recorded number, not a gate).
- [ ] Add the CI job. Keep the job's `timeout-minutes` under the repo's rule; keep `permissions` read-only; pin the new action version like the others.
- [ ] Write the "What Bun cannot run" list into `docs/agents/commands.md` with the reason for each item (not "Bun is slower").

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| Each fixture on Node 24 | Passes every row at fixture thresholds; file passes `checkOffline` |
| Each fixture on Node 26 | Same scores as Node 24 |
| Each fixture on Bun | Same scores as Node 24, or the item is on the "cannot run" list with its first error |
| `frames-deep` | Every frame's text is in the file, at depth 4, with `losses: []` |
| Sandboxed frame without `allow-scripts` | Text present |
| `srcdoc` frame inside a cross-origin frame | Text present; its `about:srcdoc` fragment links follow the E2 rule |
| A fixture that has a `losses` expectation (for example `frame-unreadable` on the page route) | The `chrome` route expectation is what is tested, not the page route's |
| Two runtimes capturing at once on one machine | No cross-talk (separate profiles and proxies); CI runs them one after another |
| Chrome absent | The tests fail with `NO_BROWSER`; they do not skip |
| A planted regression: the route drops the inner frame | `frames` and `frames-deep` fail on every runtime |

## Acceptance criteria

All fixtures pass on Node 24 and Node 26 in CI, and on Bun to the extent recorded. The list of what Bun cannot run exists with reasons. The planted regression fails on all three. `make ci` still passes, and the Node 26 job is in the workflow.

## Tests

The matrix is the test: at least 8 fixtures times 3 runtimes, one planted regression, one cross-runtime equality check. Planted fault: drop the inner frame in the capture script through a test-only flag, and show that the nested-frame tests fail.

## Verification

```sh
node --test packages/harness/test/route-fixtures.test.ts
bun packages/harness/src/capture-fixtures.ts /tmp/c12-bun && node --test packages/harness/test/route-fixtures-bun.test.ts
make ci
```

## Docs to update

`docs/agents/commands.md`, `docs/agents/ci-and-release.md`, plan section 6 (Node 26 and Bun as tested), plan section 8's row if wording moves, plan section 9.4. If the Bun list is long, a short note in `AGENTS.md` environment quirks with the date.

## Risks and open questions

1. **Node 26 in CI: decided (D76).** The job installs a major that `.nvmrc` does not pin. The repo's pins are "the oldest Node major"; a second major is new. The owner chose a separate job, which leaves the existing ones alone.
2. **We do not yet know what Bun cannot do.** The size of the gap depends on the first failures. If Bun cannot run the CDP pipe, the proxy or the scorer, the gate wording ("Fixtures on ... Bun") means capture on Bun and scoring on Node. Needs the owner to confirm that reading before the gate is called met.
3. **CI time.** Eight fixtures on three runtimes start Chrome 24 times. Measure; if over ten minutes, share one browser per runtime.
4. **Local runs of Node 26.** A laptop without Node 26 cannot run the Node 26 case. The README names the CI job as the evidence.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

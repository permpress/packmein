# C14: Close the Chrome and command line step with dated evidence

> **Decided 2026-12-05 (D83).** The user-agent token is decided: the route sends `packmein/<version>`. The step below that waited on it is satisfied. The typed yes for the live run is still needed and was NOT given: the owner has not agreed to the real-page run, so this todo still stops before it.

| Field | Value |
|---|---|
| ID | `C14` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 8 (the whole gate row), 7.2, 7.3 and 9.4 (row C14) |
| Depends on | C12, C13, C8c, H1 |
| ADRs | None |
| Branch | `docs/c14-chrome-step-gate` |
| PR title | `docs(plan): record the evidence for the Chrome and command line gate` |
| Size | S (planned 150 lines of documents; the work is the run, not the diff) |
| PR | — |

> **On hold until secrets are removed.** Plan section 5.6 removes passwords, hidden inputs, payment fields and one-time codes from saved files. B10's walker does not yet (it says no real page should be saved before the forms todo). When the forms todo of rows 11 onward exists and is done, add it to `Depends on`. Until then this banner overrides `Depends on`, and no real page may be run.

> **Needs the owner before the run.** The real-page run loads public third-party pages from this machine or from CI. That needs the owner's typed yes in the session that makes the call, with the numbers (see the Steps). No part of this todo runs without it.

## Goal

Decide whether the step's gate is met, and write down the proof. The gate (plan section 8) is: "Fixtures on Node 24, 26 and Bun with nested cross-origin frames; egress tests; stated page sizes verified in Chrome; 60% of real pages pass". Each clause points at dated evidence: [C12](C12-fixtures-on-node-and-bun.md), [C8c](C8c-egress-tests.md), [C13](C13-stated-page-sizes.md), and the real-page run of [H1](H1-real-page-runner.md). The plan then says whether the step is done. "A step is done when its gate has dated evidence."

## Context

- Plan section 8: the gate row; "Recommendation: the first usable release follows the Chrome and command line step"; "Pull requests run `make ci` and fixtures. Nightly jobs run real pages under Node and Bun. A weekly live run reports drift without blocking." Section 7.2: real-page rows. Section 7.3: "Until legal advice exists, real-page runs load public pages live, keep only addresses and scores ... At least 100 pages, each captured three times."
- [H1](H1-real-page-runner.md): the runner and the page list with its `listSha256`. "A result counts as evidence for a step's gate only if the list was merged before the run and `listDirty` is false." Its two gates are 99% capture within 60 s and the pass share, with `--gate chrome-step` at 0.6. Its open question 1 asks the owner whether the runner may load real pages at all (D7).
- [H2](H2-scheduled-real-page-runs.md): the nightly and weekly runs, which wait for this step to have a route and egress tests.
- `docs/guidelines/stop-and-ask.md`: a live call to a shared service or third parties needs the owner's typed yes in your own session, with the number of calls stated.
- Decision D23 and the plan: the first release of the Chrome route is the owner's call; the packages are private.

## Scope

**In scope:** collecting the four pieces of evidence; the one live run (after the owner's yes) on the merged list, under Node and under Bun; the gate arithmetic; the plan edits; the Implementation Records; stating failures plainly.

**Out of scope:** changing any threshold or the gate to make it pass (the owner decides that, in the open); fixing capture bugs the run finds (each becomes its own todo or bug record); publishing a package; scheduled runs (H2).

## Target files

| File | Change |
|---|---|
| `docs/research/capture-engine/chrome-step-gate.md` | (new) the evidence page: the four clauses, each with its date, commit, command and number; the live run's summary (counts, shares, `listSha256`, versions), with addresses only for pages that failed, never page content |
| `docs/plans/packmein-v1.md` | section 8: the gate row gets "evidence: <link>, <date>"; section 9.4: the rows marked done; section 9.1 or 4: a result paragraph; the `Todos:` line |
| `docs/research/capture-engine/README.md` | link the page |
| `docs/todos/ready/README.md`, `docs/todos/README.md` | no change unless a board rule moved |

## Steps

- [ ] Before anything live, check the evidence that needs no live call: C12 (CI run on `main` that includes Node 24, Node 26 and the Bun result), C8c (the matrix, with its residual cases), C13 (the results page). Copy each date and commit into the evidence page. If any is missing or red, stop and report; do not run the live part.
- [ ] Check that the user-agent token decision is made (C3, risk 2). It is (D83, 2026-12-05): the route sends `packmein/<version>`. H1 matches robots rules on its own token, `packmein-harness`; see H1's note. This check no longer stops the run, and the next step still does.
- [ ] Check the merged list: `packages/harness/real-pages/pages.json` is merged, and `listDirty` will be false. Check `gh pr list` for open changes to it.
- [ ] **Ask the owner.** State: about 120 pages, six loads each (three references, three captures), about 720 page loads and their subresources, third-party sites, no cost in money, the user-agent token and rate limits of H1, no stored copies. Quote the owner's words in the decision log format of `stop-and-ask.md`. Without a typed yes, stop and report.
- [ ] Run, from the clean `main` checkout of the merged list: from `packages/harness`: `node src/real-run-cli.ts --live --route '../cli/dist/main.js {url} -o {out} --report {out}.json --timeout 50s --viewport 800x600' --runtime node --gate chrome-step --out run-node.json`, and again with `--runtime bun`; use H1's exact argument form if it changed. Never through `pnpm` (exit codes). Keep the JSON out of the repository; copy only the summary into the evidence page.
- [ ] Read the result: `valid`, `complete`, `meetsGate`, `passShare` (needs at least 0.6 over at least 100 judged pages), `captureSuccess` (0.99 within 60 s), the noisy share (at most 20%), `skipped` counts. Report both runtimes.
- [ ] If a gate clause fails, record the number, the date and the likeliest cause, and open the follow-up todos or bugs. The plan's row says "not met" with the date. Do not edit thresholds, the list or the exclusions to pass.
- [ ] If every clause is met, write "met on <date>" in the plan with the links, and mark rows C1a to C14 done.
- [ ] Ask the owner, in the same message as the report, the decisions that this step leaves open (see the risks): the per-route limits of D25, whether to make packages public or publish a first release, and what H2 may now schedule.
- [ ] Update `H2`'s banner if H1's evidence changes what H2 may run (only to say that this todo is done).

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| The owner has not said yes to the live run | Nothing live runs; the todo stays `ongoing`; the report says why |
| `listDirty` is true, or the list changed after the run | The run is not evidence; rerun |
| The run is `valid: false` (browser did not start, route failed, over 10% `no-reference`) | Not evidence; record the reason |
| The pass share is 0.57 | The gate is not met; the page says so with the number; no threshold changes |
| Bun fails where Node passes | Recorded per runtime; the gate wording ("Node and Bun") is read by the owner |
| A page asks a private address during the run | The egress policy refused it; the count is in the summary; no page fails for it |
| A run finds a safety failure (a request or script when a saved file is opened) | The step is not done whatever the share; a bug record is opened first |
| Real-page results show a page's own content in an error message | The page is removed from the evidence page and from the list, and the occurrence is reported |

## Acceptance criteria

The evidence page has a dated line for each clause of the gate with a commit or a CI run, and the plan's row says met or not met, with the date. No page content, cookie, token or full address with a query appears in the repository. The owner's yes is quoted if the live run happened.

## Tests

None committed. The check is the run and `make check` for the documents.

## Verification

```sh
make check
gh run list --branch main --limit 5       # evidence for C12
```

## Docs to update

`docs/plans/packmein-v1.md`, the research README, `docs/todos/ready/README.md` (after the move), and `H2`'s banner if this todo changes it.

## Risks and open questions

1. **The 60% target is unmeasured.** Plan 7.2 calls every threshold a proposal. If the first run is at 40%, the owner decides whether to fix the route, to recalibrate, or to accept; this todo only reports.
2. **Cookies and storage.** Many real pages read less with cookies off; the run uses the default `isolated`. Whether to also run with `off` is the owner's call.
3. **Per-route limits (D25).** After C13, the owner may want new defaults. A separate todo changes the constants.
4. **First release.** Plan 8: "the first usable release follows the Chrome and command line step". Making the packages public, first publishing by hand (`docs/guides/first-publish.md`) and adding a changeset are all the owner's call (D23 holds the changeset for core's types). This todo asks and does not act.
5. **H2.** The nightly runs reach third-party sites every day. They need their own yes (H2's own todo says so).

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

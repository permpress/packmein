# R4: Find the cause of two flaky tests and fix both without weakening them

| Field | Value |
|---|---|
| ID | `R4` |
| Status | `ongoing` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (CI follow-up) |
| Depends on | R3 |
| ADRs | None |
| Branch | `fix/r4-two-flaky-tests` |
| PR title | `fix(harness): stop two tests failing under load` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Two tests failed and then passed on a rerun. Read the logs, find the cause of each, and fix it so that the test still proves what it proves now. A longer timeout, a retry that hides the failure or a weaker assertion is not a fix (AGENTS.md rule 6).

| Test | File | Seen |
|---|---|---|
| `a dedicated worker is attached, set up and marked as a worker` | `packages/harness/test/cdp-targets.test.ts` (line 109) | failed on PRs #99 and #100 in node shard 2; passed on rerun |
| `time and peak memory of opening each fixture are recorded` | `packages/harness/test/cost.test.ts` (line 88) | failed with `no memory was read` twice on PR #102; R3's record lists a first failure |

## Context

- [R3](../done/R3-shard-the-code-job.md), "What is open": the `cost.test.ts` failure, and the month-long count of reruns that decides whether more is needed.
- The worker test waits with `until` for a target of kind `worker`, calls `tree.settled()`, asserts the setup ran once and the worker's `parentSessionId`, then evaluates `self.started`. Its target code is `packages/cdp/src/targets.ts`.
- The cost test uses `measured` in `packages/harness/src/cost.ts`: a sampler reads `ps` every `SAMPLE_EVERY_MS` while the work runs. It retries once if no sample came. A short Chrome run on a slow machine can end before the first answer from `ps`.
- Guess, to be confirmed by the logs: both fail under load timing.

## Scope

**In scope:** the logs of the failed runs; a reproduction under load; the fix of each; a short note of each cause in the Implementation Record.

**Out of scope:** the sinkhole family of E14 (B10g); `SLOW_TESTS` (R5); other flaky tests.

## Target files

| File | Change |
|---|---|
| `packages/harness/test/cdp-targets.test.ts` and/or `packages/cdp/src/targets.ts` | the fix for the worker test, in the test if the wait is wrong and in the code if the tree is |
| `packages/harness/src/cost.ts` and/or `packages/harness/test/cost.test.ts` | the fix for the memory read |
| `docs/agents/commands.md` | a line if the fix adds a rule for tests under load |

## Steps

- [ ] Check the dependency: `ls docs/todos/done/R3-*.md` lists the file.
- [ ] Fetch the logs: `gh pr checks 99 100 102`, then `gh run view <id> --log-failed` for each failed run. Write down the assertion that failed, the message and the line.
- [ ] Reproduce under load. Run each test alone 50 times, then with `yes > /dev/null` on every core (or `stress-ng`) in the background, and note the failure rate. Tests run under `perl -e 'alarm N; exec @ARGV'` as the repository does.
- [ ] Worker test: find which assertion fails. Candidates to rule in or out: the worker target appears before `settled()` has run its setup, so `commands` is empty or doubled; `parentSessionId` is read from `tree.targets()[0]` when the order of targets changes; the worker is evaluated before it resumed. Fix the wait or the tree, not the number of tries.
- [ ] Cost test: read the failed log for which fixture. Candidates: `ps` is not answered in time for a short run, and the one retry fails the same way. A fix that keeps the assertion: sample once inside the work, when the page has loaded and Chrome is certainly alive (a hook that `measured` calls), in addition to the timer.
- [ ] After each fix, repeat the load run with the same count and write both rates in the record.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| Worker test, 50 runs under load | 0 failures |
| Cost test, 50 runs under load, each of 4 fixtures | 0 failures; memory above 1,000,000 bytes read for each |
| `ps` missing (`no-such-ps-command`) | Memory is `undefined`, not 0, as the existing test says |
| Cost test on a platform other than macOS or Linux | Unchanged |

## Acceptance criteria

Each failure is explained in the record with the log line that shows it. The assertions are as strong as before or stronger. The load runs show no failure.

## Tests

The two tests themselves, plus a new unit test for any new seam in `measured` (a fake `ps` that answers late). Planted fault: delay `ps` beyond the run; the cost test must fail the way it did, and pass with the fix.

## Verification

```sh
node --test packages/harness/test/cdp-targets.test.ts packages/harness/test/cost.test.ts
make check
make test
```

## Docs to update

`docs/agents/commands.md` only if a rule is added; R3's "What is open" points here.

## Risks and open questions

- If the logs have expired (GitHub keeps them 90 days; these are days old) or show something else than load, say so and ask before choosing a fix.
- A real defect in `targets.ts` makes this a bug; record it under `docs/bugs/` per the triage guideline and fix it in its own commit.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

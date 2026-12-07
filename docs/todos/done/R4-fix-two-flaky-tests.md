# R4: Find the cause of two flaky tests and fix both without weakening them

| Field | Value |
|---|---|
| ID | `R4` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (CI follow-up) |
| Depends on | R3 |
| ADRs | None |
| Branch | `fix/r4-flaky-tests` |
| PR title | `fix(harness): stop two tests failing under load` |
| Size | S (under 200 changed lines) |
| PR | [#113](https://github.com/permpress/packmein/pull/113) |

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

- [x] Check the dependency: `ls docs/todos/done/R3-*.md` lists the file.
- [x] Fetch the logs: `gh pr checks 99 100 102`, then `gh run view <id> --log-failed` for each failed run. Write down the assertion that failed, the message and the line.
- [x] Reproduce under load. Run each test alone 50 times, then with `yes > /dev/null` on every core (or `stress-ng`) in the background, and note the failure rate. Tests run under `perl -e 'alarm N; exec @ARGV'` as the repository does.
- [x] Worker test: find which assertion fails. Candidates to rule in or out: the worker target appears before `settled()` has run its setup, so `commands` is empty or doubled; `parentSessionId` is read from `tree.targets()[0]` when the order of targets changes; the worker is evaluated before it resumed. Fix the wait or the tree, not the number of tries.
- [x] Cost test: read the failed log for which fixture. Candidates: `ps` is not answered in time for a short run, and the one retry fails the same way. A fix that keeps the assertion: sample once inside the work, when the page has loaded and Chrome is certainly alive (a hook that `measured` calls), in addition to the timer.
- [x] After each fix, repeat the load run with the same count and write both rates in the record.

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

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-07)

The todo named two tests. The owner's coordinator added three more (a sinkhole failure that showed twice, a service-worker test, and a boxes test that is the same sinkhole failure). Each cause below comes from the failed GitHub logs; what I could and could not reproduce is stated per item.

### 1. `a dedicated worker is attached, set up and marked as a worker`

- **Log:** `AssertionError: Expected values to be strictly equal: + undefined - true` at `cdp-targets.test.ts:133`, node shard 2, on runs 47743901001, 47744787768, 47757389078 and 47817232148 (first attempts; all passed on rerun).
- **Cause:** `Runtime.evaluate` can be answered right after `Runtime.runIfWaitingForDebugger`, before the worker's script has run. A scratch test showed it: the first evaluate after `tree.settled()` returned `undefined` at 1 ms, and the next returned `true` 1 ms later. The tree is correct; the test took an answer as proof that the script had run.
- **Fix:** the test waits with `until` for `self.started === true`. It still proves that the worker was resumed and that its script ran. `targets.ts` is unchanged.
- **Not reproduced:** 0 failures in 140 natural and loaded runs (load 15 to 215), so the failure rate is not measured.

### 2. `time and peak memory of opening each fixture are recorded`

- **Log:** `text: no memory was read` (later `frames` and `image`) at `cost.test.ts:106`, node shard 1, on six runs, three of them attempts 1 to 3 of run 47856694283. Each failing fixture ran two Chrome sessions of 3 to 5 s, about the normal length. So `ps` was read many times and never listed the browser.
- **Cause, not confirmed:** I could not reproduce it on macOS (0 of 12 runs, `ps` takes 50 ms at load 145) and no Linux was available. Two defects in `measured` can produce it, and I fixed both. A read that took more than 2 s was killed and its answer thrown away. And the timer could end with no read at all if `ps` took its snapshot after Chrome had stopped; an Opus review reproduced this with a `ps` that starts 4 s late.
- **Fix (pull request #114, merged first because it blocked other pull requests; the cost test then passed on Linux):** `measured` gives `work` a `readNow` hook; `watchIsolated` takes `beforeStop` and awaits it while the browser is up, so one read is certain. No read is killed while the run lasts, and the read in flight at the end is awaited. The retry in the test is gone. `Measured.reads` counts the reads and names each kind of failure, and the assertion message prints them, so a repeat names its own cause.
- **Tests:** a fake `ps` that takes its snapshot 1.5 s after it starts passes only when the work waits for `readNow` (the planted fault), and a missing `ps` says `ps failed (ENOENT)`. A missing `ps` still gives `undefined`, not 0.

### 3 and 5. `a connection that named no destination` in `boxes.test.ts`

- **Log:** `asked for more than the local origins: a connection that named no destination` from `openLivePage` via `readLiveBoxes`, in "font keeps every box" (run 47746701535, 3.9 s) and "a shift of frames-same-origin by 5 pixels fails" (run 47867909206, 4.5 s). The second is not a pixel score, so there is no render noise. A third hit after the B10f wait was on the R3 branch (run 47740882357, `cdp-capture-text.test.ts`, `readLiveState`). So it is not only on PR #99's branch, and it is not a regression from B10g. No other failed run of the last 200 had the message.
- **Cause, probable and not shown:** neither boxes failure reached the 5 s bound of `settled()`. So a connection arrived or closed silent after the last check, while the browser stopped, or Chrome closed a silent connection before it (D119 keeps that one listed). I could not tell which. Not reproduced: 0 of 25 loaded runs.
- **Not fixed.** A first try (`Sinkhole.pageEnded()`, leaving out a silent connection that arrives after the last check) was removed after an Opus review: it could hide a page connection whose request was still in flight, and it relaxed D119 without an owner decision. The owner keeps D119 as it is until the diagnostics show a case.
- **Built instead:** `Sinkhole.silentConnections()` says, for each silent entry, whether the connection was still open or had closed (and after how many milliseconds) and how many bytes it had sent. `openLivePage` appends this to its error. The list itself is unchanged. The next failure will say which case it is.
- **Moved:** `beforeStop` (item 2) runs before `settled()`, so no long read sits between the last check and the stop.

### 4. `a live page with a service worker that loads nothing but itself opens`

- **Log:** `page.html was still loading quiet.js` at `open-live.test.ts:257`, once (run 47856694283 attempt 4).
- **Cause, probable:** the worker's script request is reported on the worker's own session, and its `loadingFinished` comes only after the harness resumes that session. A worker that attaches at the end of the 1 s quiet window leaves the request open when the events are copied. The quiet check counted time and events, not whether the worker had finished starting.
- **Fix:** `fallQuiet` takes `{ isSettled, settleLimitMs }`. `watchPage` waits until every http(s) service-worker version is installed or later, or its script got an error status, for at most 10 s. A worker that never settles (a waiting worker, or an install that never ends) is read as before. `service-workers.ts` decides; the owner's coordinator approved the wait.
- **Not reproduced:** 0 of 20 runs, and delayed script servers from 0.8 to 1.2 s did not hit the window. The 10 s bound is a time, but it only caps a wait on a state.

### Load runs, after the fixes

Worker test 40 of 40; service-worker test 20 of 20; `boxes.test.ts` "font" 8 of 8 (25 of 25 before the sinkhole change); `cost.test.ts` passes. Before the fixes the same loops had no failure either, so these runs do not show an improvement; the logs and the planted-fault tests do.

### Reviews

- The Opus review of the removed `pageEnded` change is described under items 3 and 5.
- Opus, first round: the service-worker wait hung to the 60 s limit for a waiting worker or a stuck install (fixed: `installed` counts, plus the 10 s bound); the cost fix missed a late `ps` snapshot (fixed: `readNow`).
- Opus, second round: the limit test did not show the limit holding (fixed); a doubt that `Network.responseReceived` arrives for a missing worker script (kept: without it the missing-script case ran to the 60 s limit in my run, and with it 11 s).
- The service-worker settling had both Opus rounds on the bounded version (installed counts, 10 s cap). The readability edits made after the second round, and the sinkhole diagnostics, were not reviewed by Opus again.
- Readability: a fresh agent's review is in its own commit.
- Writing review of this record: a self-review.

### Deviations and what is open

- The todo expected 50 runs under load per test and a `commands.md` line; both are not done. Nothing failed locally, so there was nothing to compare, and no rule was added. The owner accepted the logs, the confirmed worker cause, the planted faults and the diagnostics as the evidence.
- Follow-up, not built: `in-chrome.ts` builds its own refusal error in `refusedConnections` and does not yet append `silentConnections()`; it is not a one-line change, so it is left out of this pull request.
- Not reproduced at all: items 2 (cause not shown), 3 and 5, and 4.
- Whether the cost failure was a killed `ps` or a late snapshot stays open until a CI failure prints its `reads` message.
- No changeset (D23).
- **make ci:** `pnpm run check-code` before each push; GitHub's checks are the gate.

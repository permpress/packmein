# R3: Shard the `code` job so a pull request's CI takes 6 to 8 minutes

> **Approved 2026-12-07 (D148 to D150).** The owner chose 'Approve (Recommended)' for the todo and its 50% more Linux Actions minutes, 'Three, then measure (Recommended)' for N, and 'Yes to both (Recommended)' for the spike-branch measurement and for splitting `hostile.test.ts` first if it takes over about 5 minutes alone. An agent builds it now.

| Field | Value |
|---|---|
| ID | `R3` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (CI follow-up) |
| Depends on | None |
| ADRs | None |
| Branch | `ci/r3-shard-code-job` |
| PR title | `ci: split the code job into static, sharded Node and Bun jobs` |
| Size | M (about 120 lines of workflow, 80 of script, 80 of tests, and the docs) |
| PR | [#96](https://github.com/permpress/packmein/pull/96) |

## Goal

Cut the wall time that a pull request waits for CI from about 15 minutes to 6 to 8, with no check weakened or dropped. The single `code` job becomes one static job, N Node test shards and one Bun job. `gate` stays the one required check and needs all of them.

## Context

- [`.github/workflows/ci.yml`](../../../.github/workflows/ci.yml): `changes`, `docs`, `actions-lock` and `code` run in parallel, and `gate` aggregates them. `code` runs `make check-code`, installs Firefox and WebKit, then runs `make test`.
- [Makefile](../../../Makefile): `make test` runs the script tests, then `node --test "packages/*/test/**/*.test.ts"`, then `bun test ./packages`. `make ci` is `install check test`.
- [commands.md](../../agents/commands.md) and [ci-and-release.md](../../agents/ci-and-release.md) describe both and must change with the workflow.
- [B10c](../done/B10c-snapshot-walk-test-never-settles.md) and [E14](../done/E14-sinkhole-handshake-race.md): Chrome tests fail or hang when the machine is loaded. Fewer Chrome processes per machine addresses that cause.
- [B8b](../done/B8b-longer-timeout-for-slow-core-spool-tests.md) and [B10e](B10e-step-timeout-closes-the-browser.md): timeouts are the present answer to load.

## Measured baseline

Read on 2026-12-06 with `gh run view <id> --json jobs` and `gh run view <id> --log --job <code job id>`. The runner is `ubuntu-24.04` (Linux, x64); the repository is public.

| Item | Time |
|---|---|
| `code` job, four green runs (#47715653792, #47718973372, #47717830165, #47704834542) | 14.8, 15.1, 15.3 and 15.0 minutes |
| Whole run, a failed run (#47719627225) | 17.6 minutes |
| `changes`, `docs`, `actions-lock`, `gate` | 2 to 9 seconds each |
| Setup, install (cache hit), `make check-code` | about 15 seconds together |
| Install Firefox and WebKit | 29 seconds in one run, 68 to 73 seconds in the other three |
| Script tests (57 tests) | under 1 second |
| Node package tests (1,661 tests, 3 skipped) | 799 seconds (13.3 minutes), 89 percent of the job |
| Bun package tests | about 40 seconds |

The Node run starts files in parallel. The summed time of all tests in the log is 2,275 seconds, so about 2.8 files ran at once. Tests do not print their file, so I matched names to files by search. Summed test time in the biggest files, under that parallel load:

| File | Summed test time |
|---|---|
| `packages/harness/test/hostile.test.ts` (about 15 cases of 17 to 64 seconds each) | about 475 seconds |
| `packages/harness/test/hostile-fuzz.test.ts` | about 133 seconds |
| `packages/harness/test/deletions.test.ts` | about 110 seconds |
| `packages/harness/test/boxes.test.ts` | about 71 seconds |
| the other 80 files together | about 1,490 seconds |

The tests inside one file run one after another, so `hostile.test.ts` sets a floor on any split by file. Its time under load is not its time alone, and this todo's first step measures it.

## Design options

1. **Split the static checks from the tests.** `make check-code`, the script tests and the committed-scripts test (`packages/browser/test/bundle.test.ts`) run in one `static` job on Linux with no Chrome and no browser install. It finishes in about 1.5 minutes. `make check-docs` already has its own `docs` job. Cheap and safe; it saves nothing alone, because the Node tests dominate.
2. **Shard the Node tests across N matrix jobs.** A new `scripts/test-shard.mjs` prints the files of shard `i` of `N` from the sorted list of `packages/*/test/**/*.test.ts`, spreading the known heavy files first (`hostile.test.ts`, `hostile-fuzz.test.ts`, `deletions.test.ts`, `boxes.test.ts`, `cdp-capture-text.test.ts`) and dealing the rest in turn. A deterministic list needs no timing file, and `--check` proves coverage. Node's own `--test-shard=i/N` also splits by file, but it prints no list to compare with, so the union cannot be proved. Recommended: N = 3. The measured 799 seconds divide to about 270 seconds per shard if the load falls in proportion, plus about 90 seconds of setup, which gives 6 to 7 minutes. N = 4 gains little while `hostile.test.ts` is whole.
3. **A separate Bun job.** It builds, then runs `bun test ./packages`: about 40 seconds of tests and 45 seconds of setup. It runs in parallel with the shards and does not lengthen the wall time. Recommended, because Bun skips most Chrome tests and needs no browser install.
4. **Keep `gate` as the one required check.** `gate` adds `static`, `node` (the matrix) and `bun` to its `needs`. Each new job carries the same `if: needs.changes.outputs.code == 'true'` as `code`, so a docs-only pull request skips them and `gate` still passes. A matrix reports one combined result: any failed or cancelled shard fails `gate`.

**Recommendation:** options 1 to 4 together, N = 3, with a measurement first (step 1). If `hostile.test.ts` alone takes more than about 5 minutes on a runner, split that file in a separate todo before this one is claimed, or the 8-minute target fails.

## Branch protection

`gh api repos/permpress/packmein/branches/main/protection` worked on 2026-12-06. The only required status check is the context `gate` (GitHub Actions app 15368), `strict` is false, signed commits and linear history are required, and no review is required. New jobs therefore need no settings change, and renaming or adding a matrix leg cannot leave a required check pending forever. I could not verify rulesets (`gh api repos/permpress/packmein/rulesets`) or the organisation's concurrent-job limit; a ruleset could require other checks. Step 2 lists them.

## Cost in Actions minutes

GitHub bills each job in whole minutes. Before: four small jobs (4 minutes) plus `code` (15) is about 19 minutes per run. After, with N = 3: `static` 2, three shards of about 7 (21), `bun` 2, the four small jobs 4 gives about 29 minutes, 50 percent more, for about half the wall time. The saving in wall time is paid for in total minutes; every shard repeats checkout, install and build.

Standard Linux runners are free and unmetered for a public repository, so the extra minutes cost no money today. If the repository turned private, Linux minutes would count at 1 times, and a macOS runner at 10 times, so this todo proposes no macOS runner. `code` runs on `ubuntu-24.04` today, as the workflow comment explains (Playwright's browser installer needs it). The same free allowance has a concurrent-job limit that I could not read; with 5 jobs per run, several open pull requests could queue.

## The load and flake angle

Each shard has its own machine, so at most about a third of today's Chrome processes run together. [B10c](../done/B10c-snapshot-walk-test-never-settles.md) and [E14](../done/E14-sinkhole-handshake-race.md) trace slow settling and the handshake race to load, so sharding should cut load-sensitive failures. This is a prediction. Four of the last 25 runs failed, and run metadata alone cannot attribute them to load, and the acceptance below counts them over a month.

## Scope

**In scope:** the workflow, `scripts/test-shard.mjs` and its test, the new Make targets, and the docs below.

**Out of scope:** splitting `hostile.test.ts` (step 1 showed it was needed, and owner answer 4 asked for it first, so this pull request does it in a separate commit); any macOS or Windows runner; changing a test's content; `release.yml`, whose `test` job keeps running `make ci` whole.

## Target files

| File | Change |
|---|---|
| `.github/workflows/ci.yml` | `code` becomes `static`, `node` (matrix `shard: [1, 2, 3]`) and `bun`; `gate` needs all three; the Firefox and WebKit install moves to the shards that hold `offline-engines.test.ts` |
| `.github/workflows/actions.lock` | Refreshed with `gh actions-lock` if an action or its version changes |
| `scripts/test-shard.mjs` | (new) prints shard `i` of `N`; `--check N` fails on an empty shard, a file in two shards, or a union that differs from the full list |
| `scripts/test/test-shard.test.mjs` | (new) tests for the above, including the empty-shard case |
| `Makefile` | `test-static`, `test-node SHARD=i/N`, `test-bun`; `test` still runs all three in order |
| `docs/agents/commands.md` | The new targets and the sentence "CI runs `make check-docs`, `make check-code` and `make test`" |
| `docs/agents/ci-and-release.md` | The job layout, the shard rule, and the note that `release.yml`'s `test` job must still match |

## Steps

- [ ] 1. Measure. On a branch, run each file of `hostile.test.ts`, `hostile-fuzz.test.ts`, `deletions.test.ts`, `boxes.test.ts` and `cdp-capture-text.test.ts` alone on a GitHub runner and record its wall time. If `hostile.test.ts` alone exceeds 5 minutes, stop and report.
- [ ] 2. List what could not be read: `gh api repos/permpress/packmein/rulesets` and the concurrent-job limit. Record them in the PR.
- [ ] 3. Write `scripts/test-shard.mjs`: sorted file list from the same glob as `make test`; heavy files placed first, one per shard in turn; the rest dealt in turn; a shard with no file exits with an error, because `node --test` with no file runs everything.
- [ ] 4. Write its tests: the union of shards 1 to N equals the full list, no file is in two shards, an empty shard fails, and the output does not change between runs.
- [ ] 5. Move the committed-scripts test and the script tests into `static` through `make test-static`, so they run once.
- [ ] 6. Edit `ci.yml`: add the three jobs, the `if`, the timeouts, and `gate`'s `needs`. Run the `--check` in `static`, so a test file added later lands in a shard or the build fails.
- [ ] 7. Keep `make test` and `make ci` running everything in one process, so a local run is unchanged.
- [ ] 8. Update the docs in the table above; refresh `actions.lock` if needed.
- [ ] 9. On a throwaway branch, plant one failing test in a file of each shard, in `static`, and in a Bun-only path, and confirm each fails `gate`. Delete the branch.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A shard that finds no test file | The script exits with an error; CI never falls back to running every test |
| A new test file | Lands in exactly one shard; `--check` passes with no edit |
| A test that reads another file's output or shared state | Passes or fails the same in every shard; step 1 and the planted run show any case. Fix the test, never the split |
| `bundle.test.ts` (the injected-bundle check) | Runs once, in `static`, after a build; stale `generated/injected.ts` still fails |
| A docs-only pull request | `changes` reports false, the new jobs skip, `gate` passes |
| A cancelled or failed matrix leg | `gate` fails |
| A workflow change | `actions-lock` job passes; the lockfile is current |
| Chrome version changes between shards | The Chrome version prints in each shard, as today |

## Acceptance criteria

- The median time from the start of CI to a green `gate` is 8 minutes or less over five consecutive pull requests, and the longest is under 10. It was 15 to 15.3 minutes.
- Shards 1 to 3 together report 1,661 Node tests, `static` reports 57 script tests, and `bun` reports the same count as before the change.
- The union check passes, and a planted failure in each job fails `gate`.
- Total billed minutes per run are at most 32, against about 19 before.
- Over the month after merging, the count of `code`-family failures that pass on rerun is no higher than before.

## Tests

Script tests for `scripts/test-shard.mjs` (at least 6 cases, in the table above). The planted-failure run in step 9 is manual evidence and goes in the PR body.

## Verification

```sh
make check-docs
node scripts/test-shard.mjs --check 3
node --test scripts/test/test-shard.test.mjs
make ci
gh pr checks <number> --watch
```

## Docs to update

`docs/agents/commands.md`, `docs/agents/ci-and-release.md`, and plan 9.2 (this row moves to done).

## Risks and open questions

- A split by file cannot beat the longest file. If `hostile.test.ts` dominates, the target needs a file split first.
- Setup is repeated per shard, about 90 seconds each; a cache miss on the pnpm store or on the Playwright browsers costs more.
- A hand-kept heavy-file list goes stale. The `--check` keeps coverage whole but not balance; the todo accepts that and checks balance in the acceptance run.
- Answered 2026-12-07 (D148 to D150): (1) yes, (2) three, then measure, (3) yes, (4) yes, split first if it takes over about 5 minutes alone. The questions were: (1) Is 50 percent more total minutes acceptable? (2) N = 3, or 4? (3) May the first step run the measurement on a spike branch? (4) Should `hostile.test.ts` be split first?

## Owner answers of 2026-12-07 (D148 to D150)

1. Approve R3. About 50 percent more total Linux Actions minutes is accepted.
2. Use three Node shards (N = 3), then measure.
3. The measurement step may run on a spike branch. A few workflow runs of Actions minutes are allowed for it.
4. Split `hostile.test.ts` first if it takes more than about 5 minutes alone on a runner.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`, after the owner's yes (2026-12-07)
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run on the script; findings fixed or explained
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make ci` green; `gate` green on the pull request
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-07)

### Result

Built as planned: `static`, a three-shard `node` matrix and `bun`, with `gate` needing all of them. On the pull request, the first green run took 7.4 minutes from start to a green `gate`, and the final one 7.1, against 15 before. The acceptance target (a median of 8 minutes or less over five pull requests) is open until five later pull requests have run; see "What is open".

### Step 1: the measurement

It ran on `spike/r3-ci-timings`, which is pushed and never merged: one push, so one workflow run (47731805577) on `ubuntu-24.04` with Chrome 158.0.8127.88. Five jobs ran one heavy file each, and one job ran every test file alone, one after another.

| File alone on a runner | Seconds |
|---|---|
| `hostile.test.ts` | 478 (495 in the serial job) |
| `boxes.test.ts` | 156 (167) |
| `deletions.test.ts` | 145 (164) |
| `cdp-capture-text.test.ts` | 137 (134) |
| `hostile-fuzz.test.ts` | 121 (122) |

The serial job took 2,523 seconds for 89 files, and 68 of them took under 30 seconds (203 seconds in all). `hostile.test.ts` alone exceeded 5 minutes (8 minutes), so it was split first, as the owner asked. Its 16 topic tests (about 440 of the 478 seconds) now live in `hostile-topics-1.test.ts` to `-3`, about 150 seconds each; the rest stays in `hostile.test.ts`. The 34 tests and their names are unchanged.

### What was built

- `scripts/test-shard.mjs` and `scripts/test/test-shard.test.mjs`: shard `i/N` of the sorted list from the glob of `make test`. Files in `SLOW_TESTS` (the 24 that took 30 seconds or more in the serial job, with those seconds; the four hostile files are estimates after the split) go first, each into the shard with the least time so far; every other file counts as 3 seconds. `--check N` fails on an empty shard and on a stale name; `--static` prints the files that `make test-static` runs. The three shards come out within a few seconds of each other in serial test time.
- `Makefile`: `test-static`, `test-node SHARD=n` (the count is `NODE_SHARDS`) and `test-bun`. `test-node` builds the file list first and stops if the script fails or prints nothing, so `node --test` never runs with no file. `make test` and `make ci` are unchanged.
- `.github/workflows/ci.yml`: the jobs above. No action was added or changed, so `actions.lock` needed no change, and `gh actions-lock --verify` passes.
- `gate` reads every needed job from `toJSON(needs)`. `changes`, `docs` and `actions-lock` must succeed. The three code jobs must succeed when `changes` reports `true` and must be skipped when it reports `false`; any other value fails. A failed, cancelled, missing or empty result fails. This is stricter than the old gate, which accepted `skipped` for every job. `scripts/test/ci-gate.test.mjs` runs the real step on each case.
- `docs/agents/commands.md` and `ci-and-release.md`: the targets, the job layout, the shard rule and the gate rule.

### Numbers

| | Before (`code` job) | After (first green run, #96) |
|---|---|---|
| Wall time, start to green `gate` | 14.8 to 15.3 minutes (17.6 for a failed run) | 7.4 minutes |
| Slowest job | `code`, about 15 minutes | `node (2)`, 7.2 minutes |
| Billed minutes per run | about 19 | about 29 (`static` 1, shards 7, 7 and 8, `bun` 2, four small jobs 4) |
| Node tests | 1,771 in 89 files, 3 skipped (serial job on the base tree) | 521 + 419 + 826 = 1,766 in the shards, plus 5 in `static` (`bundle.test.ts`): 1,771, 3 skipped |
| Bun tests | 1,246 pass, 525 skip, 0 fail in 89 files (run on the base tree) | 1,246 pass, 525 skip, 0 fail in 92 files |
| Script tests | 57 | 84 (27 new, in `static`) |

The todo's 1,661 Node tests were counted on an older tree; the tree this branch started from already ran 1,771.

### Step 2: what could not be read

- `gh api repos/permpress/packmein/rulesets` returned an empty list on 2026-12-07: no rulesets, so no other required check.
- The organisation's concurrent-job limit needs `admin:org`, which the agent's token lacks (HTTP 403). It is still unread.

### Step 9: planted failures

The throwaway pull request #97 (branch `spike/r3-planted-failures`, closed unmerged) planted one failing test in each job: a script test (`static`), one in a file of each Node shard, and a test that fails only under Bun. Its run is in the pull request body of #96. The gate's script is also tested for every job in every failing state, in `ci-gate.test.mjs`.

### Deviations

- Firefox and WebKit are installed in every shard, not only where `offline-engines.test.ts` lands: `snapshot-shadow.test.ts` also opens them, and a file moved later would otherwise fail in the wrong shard. It costs about a minute in each.
- `bundle.test.ts` is in no shard: `make test-static` runs it once.
- `gate` is stricter than before, as above.
- The `bun` job starts Chrome once before the tests. Two of its first three runs failed: Bun gives a hook 5 seconds, `pack-resources.test.ts` starts Chrome in a hook, and the first start on a fresh runner was slower (the old job had run Chrome in the Node tests first). The cause rests on the timing of the failures; with the warm-up three runs in a row passed. No test changed.
- No changeset (D23).

### What is open

- The median over five pull requests (target 8 minutes or less, longest under 10) and the month-long count of reruns that pass. The second needs a month.
- Two shard failures passed on a rerun. `cost.test.ts` read no memory once: it samples `ps` against a short Chrome run. `cdp-capture-text.test.ts` once got "a connection that named no destination" from the sinkhole, the family that [E14](E14-sinkhole-handshake-race.md) describes. In 8 shard runs, 2 failed this way, against four failed runs of the last 25 before. If they recur more often than before, they need their own todo; the month-long count in the acceptance criteria decides.
- Balance: the shards finished within 0.7 minutes of each other. `SLOW_TESTS` goes stale as files change; `--check` does not see that.

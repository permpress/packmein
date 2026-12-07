# R5: Split hostile-topics-2.test.ts and refresh SLOW_TESTS

| Field | Value |
|---|---|
| ID | `R5` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (CI follow-up) |
| Depends on | R3 |
| ADRs | None |
| Branch | `ci/r5-split-hostile-topics-2` |
| PR title | `ci: split hostile-topics-2 and refresh the slow-test times` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

R3 estimated about 150 s for each of its three topic files. Measured, `hostile-topics-2.test.ts` takes about 207 s alone, and the node shard that holds it sets the CI wall time. Split it again the way R3 split the original, and re-measure `SLOW_TESTS` in `scripts/test-shard.mjs`, whose numbers are R3's estimates and are R3's estimates as of December 2026.

## Context

- [R3](../done/R3-shard-the-code-job.md): how the split and the shards were built; "What is open" says `SLOW_TESTS` goes stale and `--check` does not see that.
- `packages/harness/test/hostile-topic-list.ts`: `TOPIC_FILES`, a list of topic lists, one per file; `hostile.test.ts` fails when a topic is in no file or in two.
- `packages/harness/test/hostile-topics-2.test.ts`: five lines that call `defineTopicTests(import.meta.filename)`. Its topics: `foreign look-alikes`, `invalid nesting`, `other E2 cases`, `page templates`, `E4 bypass inputs as page content`.
- `scripts/test-shard.mjs`: `SLOW_TESTS`, `DEFAULT_SECONDS`; `scripts/test/test-shard.test.mjs`.
- R3's spike branches `spike/r3-ci-timings` and `spike/r3-planted-failures` show how the timings were taken (one job per file, then a serial job). Reuse the method on a new branch; never merge a spike.

## Scope

**In scope:** measure each topic of file 2 alone; split into files of about 100 to 150 s; update `TOPIC_FILES`; re-run the timing job for every file over 30 s; update `SLOW_TESTS` and its comment; check shard balance.

**Out of scope:** changing what any hostile case proves; the other slow files unless the new timings show a shard more than 1.5 minutes behind the others.

## Target files

| File | Change |
|---|---|
| `packages/harness/test/hostile-topics-4.test.ts` | (new) five lines, as the others |
| `packages/harness/test/hostile-topic-list.ts` | `TOPIC_FILES` gains a fourth list; its comment gives the new time |
| `scripts/test-shard.mjs` | refreshed `SLOW_TESTS`, new file name, new date in the comment |
| `docs/agents/commands.md`, `docs/agents/ci-and-release.md` | the file count if they name it |

## Steps

- [ ] Check the dependency: `ls docs/todos/done/R3-*.md` lists the file.
- [ ] Push a spike branch `spike/r5-ci-timings` (never merged) with a workflow that runs each test file alone, one after another, on `ubuntu-24.04`, and prints seconds per file. Use R3's method from `git show origin/spike/r3-ci-timings`.
- [ ] Time each topic of file 2 alone (a temporary file per topic, or `--test-name-pattern`). Choose the split that gives files closest in time.
- [ ] Move topics in `TOPIC_FILES`. All 34 test names stay (R3 kept them), and the "a topic is in no file or two" check still passes.
- [ ] Update `SLOW_TESTS` from the new serial run: every file at 30 s or more, with the measured seconds.
- [ ] Run `node scripts/test-shard.mjs --check 3` and compare the three shards' summed seconds; they should differ by less than 30 s.
- [ ] After the pull request's CI runs, record each shard's wall time in the PR and the record.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A topic listed in no file | `hostile.test.ts` fails, as before |
| A topic listed in two files | The same |
| `--check 3` with the new file | Passes; every file is covered once |
| A stale `SLOW_TESTS` name (a file that does not exist) | `--check` fails, as before |
| Test count | Node tests: same total as before the split |

## Acceptance criteria

No hostile file takes more than about 150 s alone. The three shards are within 30 s of each other in the script's own sums and within 1 minute in CI. The Node test count is unchanged.

## Tests

`scripts/test/test-shard.test.mjs` still passes; add a case if the script changed. The existing coverage test in `hostile.test.ts` covers the topics.

## Verification

```sh
node scripts/test-shard.mjs --check 3
node --test scripts/test/test-shard.test.mjs
make check
make test
```

## Docs to update

`docs/agents/commands.md` and `ci-and-release.md` if they state the file count or the times; R3's "What is open" points here.

## Risks and open questions

- A split changes how the topics share one Chrome session if the file opens one for all (`openHostileSession`); check that each file starts and closes its own.
- Timings on a loaded runner vary by 10 to 20 percent; two runs per file are better than one.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

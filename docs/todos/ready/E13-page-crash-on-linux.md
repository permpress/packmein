# E13: Find out why `Page.crash` on a frame's session shows no crash on Linux

> Research first. [C5b](../ongoing/C5b-cdp-frames.md) needs this result before it chooses how a capture notices a frame that crashed on Linux.

| Field | Value |
|---|---|
| ID | `E13` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 9.2 and 9.4 (decision D90) |
| Depends on | C1b |
| ADRs | None |
| Branch | `docs/e13-linux-page-crash` |
| PR title | `docs(research): record E13 page crash on Linux results` |
| Size | S (a results page of about 100 lines; spike code stays on its branch) |
| PR | — |

## Goal

Answer two questions. On the Linux CI runner, why did `Page.crash` on a frame's session neither set `crashed` on the target nor end the session within 20 s, when it does both on macOS? And what can the target tree rely on to learn that a frame or a page crashed on Linux?

## Context

- [C1b](../done/C1b-cdp-targets.md), Implementation Record: "On Linux in CI, `Page.crash` on a frame's session neither set `crashed` nor ended the session within 20 s, though it works on macOS." The real-Chrome crash test therefore runs on macOS only (`CRASH_TEST` in `packages/harness/test/cdp-targets.test.ts`), and the fake-connection tests cover the handling everywhere. The owner chose 'Yes, a research todo (Recommended)' on 2026-12-06 (D90). The finding came with C1b's pull request, #70.
- `packages/cdp/src/targets.ts`: the tree enables `Inspector` on the page and on each frame, and marks a target crashed on `Inspector.targetCrashed`. A worker's session has no such domain.
- [C5b](../ongoing/C5b-cdp-frames.md): a frame that crashes is `frame-unreadable` and the other frames are kept. Today it counts on a time limit per frame read, because the crash event may never come.
- The CI image, the Chrome build and the way the runner starts Chrome (sandbox, zygote, `/dev/shm`) are the first suspects. Nothing here is measured yet.

## Scope

**In scope:** throwaway code on `spike/e13-linux-page-crash`, run on the CI runner's own Linux image (a workflow on the spike branch) and on macOS for comparison, and a results page.

**Out of scope:** changing the target tree or the crash test (C5b, after the result); crashes of the browser process itself (the pipe ends, which C2a covers); Windows.

## Target files

| File | Change |
|---|---|
| `spikes/page-crash/` on the spike branch | (new, never merged) the crash probes and a workflow that runs them on the Linux runner |
| `docs/research/capture-engine/page-crash-on-linux.md` | (new) results |
| `docs/research/capture-engine/README.md` | add the page |

## Steps

- [ ] Reproduce the C1b finding: on the Linux runner, attach to the `frames` fixture's cross-origin frame as C1b does, send `Page.crash`, and record for 20 s every event on the frame's session, the page's session and the browser session, and the result of every command sent afterwards. Repeat 5 times; record Chrome's version and build, the runner image, and the full switch list.
- [ ] Vary one thing at a time, each run 5 times: `Page.crash` on the page's own session instead of a frame's; `Page.crash` on a frame in the page's process (no session of its own); `Inspector.enable` before and after the crash; with and without `--no-sandbox`; headless modes `new` and `old` if Chrome 158 still has both; with and without `--disable-crash-reporter` and `--disable-breakpad` (the launcher sets them).
- [ ] Try the other ways to make a renderer die, and record which ones the protocol reports on Linux: `Page.crash`, `Page.crashGpuProcess` (only to rule it out), a page that runs out of memory, `chrome://crash` or `chrome://kill` reached through `Page.navigate`, and a signal to the renderer process (SIGSEGV, then SIGKILL) sent from the spike.
- [ ] For each way, record which signals reach the client: `Inspector.targetCrashed`, `Target.targetCrashed` (browser session, needs discovery), `Target.detachedFromTarget`, a command that rejects, and a command that never answers. Record the delay.
- [ ] Find the cause if one run narrows it: read the Chrome log (`--enable-logging=stderr --v=1`) of a failing run for the renderer's exit, and check whether the Linux runner's zygote, sandbox or `/dev/shm` size changes the result.
- [ ] State what the tree can rely on for a crash on Linux, and the smallest time limit that is safe for a frame read (C5b).

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `Page.crash` on a frame in its own process, 5 runs | Result per run: event seen or not, session ended or not, delay |
| `Page.crash` on the page's session | Recorded; this separates a frame problem from a crash problem |
| A renderer killed by SIGKILL from outside | Which signal the client gets, if any |
| Same probe on macOS | The control: the C1b result (event and detach) reproduces |
| A run where nothing arrives in 20 s | Recorded as "no signal" with the commands that were still answered |

## Spike branch plan

1. Branch `spike/e13-linux-page-crash` from `origin/main`, in its own worktree (`git worktree add -b spike/e13-linux-page-crash ../spike-e13 origin/main`). Never merged.
2. Commit 1: a probe script that uses `@packmein/cdp` and the harness's `withIsolatedChrome`, so it behaves like the C1b test, and prints one JSON line per event with a time stamp.
3. Commit 2: a workflow file on the spike branch that runs the probe 5 times per variation on the Linux image that the CI job uses. It writes its JSON as a job artifact and prints a summary table. Run it with `workflow_dispatch` only; no schedule.
4. Commit 3 onward: one commit per variation the first run suggests. Push every commit; the docs branch cites the final commit hash.
5. The docs branch (`docs/e13-linux-page-crash`, its own worktree) adds the results page and the done todo.

## Pass and fail criteria

- **Pass:** the cause is found and shown by a change in one factor that flips the result in at least 4 of 5 runs, or the page names a signal that arrives on every one of 5 runs for each way of crashing a renderer on Linux, with its delay. The page states what the tree relies on and the time limit for C5b.
- **Partly:** the failure reproduces on 5 of 5 runs, no signal arrives for any way of crashing, and the page says so. The result is then "the tree cannot know about a crash on Linux, so every frame read has a time limit", with the limit measured.
- **Fail:** the failure does not reproduce in 5 runs on the CI image (it may have been a one-off). The page records the runs, the C1b crash test is tried on Linux again, and the follow-up is to run it on Linux with a retry that records the outcome.

## What the result changes

- C5b: if a signal exists (an event, a detach, a rejected command), C5b uses it to mark a frame `frame-unreadable` at once, with the cause in the loss detail; if none exists, C5b keeps the time limit per frame read and the page's number becomes its default. Either way C5b's crash row says which platform it was tested on.
- C1b's `CRASH_TEST`: a signal on Linux means the crash test may run there (a separate small change, listed in the page, not part of this todo); if none exists the test stays on macOS and the README of `@packmein/cdp` says that a Linux crash may not reach the tree.
- The plan's Chrome-step risks (section 10) gain a line only if the result is "partly" or "fail".

## Acceptance criteria

The page states, per way of crashing and per platform, which signals arrive and when, with the run counts; says what the tree relies on; gives the time limit for C5b; and lists what was not tested (other Linux images, Chrome versions other than 158, a real GPU).

## Tests

None in the repository.

## Verification

```sh
make check-docs
```

## Docs to update

`docs/research/capture-engine/README.md` index, the plan's section 9.1 row for E13 (record the result), [C5b](../ongoing/C5b-cdp-frames.md)'s crash row and risks (mark a recommendation as 'recommended, awaiting owner'; never rewrite owner decisions), and the `@packmein/cdp` README line on crashes.

## Risks and open questions

- The cause may lie in the runner and not in Chrome. A result of "partly" is useful to C5b either way, because it measures the time limit.
- The workflow runs Chrome on a shared runner, so timings carry noise. Record the load average with each run.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both review rounds run (first on Opus, second independent, also Opus); findings and fixes in commit messages
- [ ] `/write-readable-code` not run if no code reaches `main`
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check-docs` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

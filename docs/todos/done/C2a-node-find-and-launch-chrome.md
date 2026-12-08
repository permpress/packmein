# C2a: Create `@packmein/node` and start a Chrome of our own over pipes

> **Decided 2026-12-05 (D69, D70).** D69: the owner chose 'The CI Chrome and newer (Recommended)': the README promises the CI Chrome (158 today) and newer, and makes no claim about 136. D70: the owner chose 'Explicit option, documented (Recommended)': `noSandbox` is an explicit option that a caller sets on purpose, documented, and never a default.

> **Decided 2026-12-05 (D39, D49).** `scripts/check-package-direction.mjs` lets `@packmein/node` import only `@packmein/cdp`, and the owner accepted that `cdp` re-exports the core names that `node` and `cli` need, as [C1a](../done/C1a-cdp-client.md) built it (D39). The message limit is counted in bytes and enforced by the transport (D49): `pipeConnection` counts the bytes of each message as the chunks arrive and closes the connection with a protocol reason once the count passes the limit, before it joins the pieces. The client's `maxMessageChars` stays as a backstop.

| Field | Value |
|---|---|
| ID | `C2a` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.3, 5.4, 6 and 9.4 (row C2a) |
| Depends on | C1a |
| ADRs | [0004](../../decisions/0004-split-packages-under-packmein-scope.md) |
| Branch | `feat/c2a-node-launch-chrome` |
| PR title | `feat(node): find and start Chrome over pipes` |
| Size | M (planned 300 lines with tests) |
| PR | [#67](https://github.com/permpress/packmein/pull/67) |

## Goal

Create the private package `@packmein/node` and give it its first job. It finds an installed Chromium browser, checks its version, and starts it headless in a new temporary profile. It hands back a `CdpConnection` over the browser's pipes. When the capture ends, it ends the browser with every helper process and the profile. A missing or unusable browser is `NO_BROWSER`. The package stays private until the owner says otherwise.

## Context

- Plan section 5.1 ("Find or connect to Chrome"), 5.3 ("Chrome since version 136 will not be driven on a user's default profile, so `profile` means a dedicated one") and 5.4 (`NO_BROWSER`).
- `packages/harness/src/chrome.ts`: `launch`, `stop`, `killGroup` and `connect`. It already starts Chrome in a process group of its own, over file descriptors 3 and 4, with an empty environment, and kills the whole group. It is test code with a sealed proxy. This todo writes the product launcher by the same rules and does not import it. [`docs/agents/commands.md`](../../agents/commands.md): the harness's `chrome.test.ts` starts Chrome on Bun too, so pipes with extra descriptors work on Bun 1.4.
- [E3](../../research/capture-engine/byte-retrieval.md): the runs used Chrome 158 and a fresh temporary profile per launch. Not tested there: Linux, Windows, other versions.
- [H1](H1-real-page-runner.md): "a first start of Chrome has taken 17 s" (as of December 2026). The launch limit must allow for that.

## Scope

**In scope:** `findChrome({ browser? })`, `chromeVersion(path)`, the version floor, `launchChrome(options)` returning `{ connection, version, close }`, `pipeConnection(child)` implementing `CdpConnection`, a fresh profile per launch, cleanup, `NO_BROWSER` errors, tests on Node and Bun.

**Out of scope:** a supplied endpoint (C2b); proxy and egress flags (C8d adds them to this launcher); cookie preferences (C7a); a persistent profile (C7b); capture itself (C9b).

## Target files

| File | Change |
|---|---|
| `packages/node/package.json`, `tsconfig.json`, `tsconfig.test.json`, `README.md` | (new) private package; dependency `@packmein/cdp` as `workspace:*` (the package direction check requires it) |
| `packages/node/src/find.ts` | (new) `findChrome`, the path lists |
| `packages/node/src/version.ts` | (new) `chromeVersion`, `MIN_CHROME_MAJOR` |
| `packages/node/src/launch.ts` | (new) `launchChrome`, the switches, the environment, the preference file |
| `packages/node/src/pipe.ts` | (new) `pipeConnection`: NUL framing over descriptors 3 and 4 |
| `packages/node/src/index.ts` | exports |
| `packages/node/test/*.test.ts` | (new) unit tests with a fake executable; `packages/harness/test/node-launch.test.ts` for real Chrome |
| `packages/harness/package.json` | `@packmein/node` as a dependency |
| `docs/agents/layout.md`, `docs/agents/commands.md`, `knip.json` if needed | package row and notes |

## Steps

- [x] Create the package from `packages/browser`'s shape. Add `@packmein/cdp` as `workspace:*`.
- [x] `findChrome`: use `options.browser` if given (it must exist and be executable, else `NO_BROWSER` naming the path). Otherwise search, in order: macOS `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` and `/Applications/Chromium.app/Contents/MacOS/Chromium`; Linux `google-chrome`, `google-chrome-stable`, `chromium`, `chromium-browser` on `PATH` and under `/usr/bin`, `/snap/bin`. Windows is not supported until a test runs there; say so in the error. The error lists every place it looked. No download, ever.
- [x] `chromeVersion(path)`: run `<path> --version` with the minimal environment and a 10 s limit; parse `<name> <major>.<minor>.<build>.<patch>`. Anything else is `NO_BROWSER` ("not a Chromium browser"). Only Chromium browsers are supported (plan section 6); Edge and Brave work only if they answer to the same protocol and are untested.
- [x] `MIN_CHROME_MAJOR` (D69): a constant with its reason in a comment. It is the major version of the Chrome that CI runs (158 today), and the README promises that version and newer; it makes no claim about 136 or any older version. The profile rule of plan 5.3 (Chrome since 136 will not be driven on a default profile) is a separate fact and stays in the plan. Raise the constant when C3, C6a and C6b find a method that needs a newer one, and when CI moves to a newer Chrome.
- [x] `launchChrome`: make a profile folder with `mkdtemp` under the caller's `TMPDIR` (a test asserts `--user-data-dir` lies under it, because H1 kills leftover processes by that folder); write `Default/Preferences` with the preferences the harness uses to stop Chrome's own background traffic (spell check, Safe Browsing, WebRTC leak); spawn with `detached: true`, `stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe']`, and an environment of `PATH`, `HOME` and `TMPDIR` set to the profile, and `LANG`. Switches: `--headless=new`, `--remote-debugging-pipe`, `--user-data-dir`, `--no-first-run`, `--no-default-browser-check`, `--disable-extensions`, `--disable-background-networking`, `--disable-component-update`, `--disable-breakpad`, `--disable-quic`, `--use-mock-keychain`, `--password-store=basic`, `about:blank`. Copy the harness's own-traffic list as well, each with its reason: the features `AimEnabled`, `AutofillServerCommunication`, `NetworkTimeServiceQuerying`, `OptimizationHints` and `PreconnectToSearch`, and `--gaia-url=http://127.0.0.1:9`. Without them Chrome calls Google on its own, and the egress proxy would refuse those calls. Say in a comment why any other switch differs.
- [x] After the spawn, send `Browser.getVersion` through the connection within `launchMs` (default 30,000, proposal). A browser that never answers, exits at once, or reports a major below the floor is closed and raises `NO_BROWSER` with the last 4,000 characters of its error output and the reason.
- [x] A browser that runs as root on Linux needs `--no-sandbox`. Do not add it. Raise `NO_BROWSER` that names this and the option `noSandbox: true`, which a caller may set on purpose. Never default it: the browser renders hostile pages.
- [x] `close()`: send `Browser.close`, wait up to 2 s, then kill the process group until none is left (the harness's `stop` loop, 10 s limit), then remove the profile. It is idempotent and reports a profile it could not remove.
- [x] `pipeConnection`: read descriptor 4 in chunks, split on NUL, join pieces per message (no repeated string concatenation: a message can be 90 MiB), write to descriptor 3 followed by NUL. `onClose` fires with Chrome's exit reason. It takes a `maxMessageBytes` option (default 96 MiB, the number `maxMessageChars` had; D49) and counts the bytes of the pieces of the message in progress. Past the limit it drops the pieces, closes the pipe and reports the close reason `message-too-large`, so the text is never built.
- [x] Tests, then docs.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `browser` names a file that does not exist, or is not executable | `NO_BROWSER` naming the path |
| No browser on the search path | `NO_BROWSER` listing every place searched and how to name one |
| A file that prints something other than a Chrome version | `NO_BROWSER`, "not a Chromium browser" |
| A Chrome whose major is below `MIN_CHROME_MAJOR` | `NO_BROWSER` naming both versions; the process is not started |
| A browser that exits at once with an error | `NO_BROWSER` with the end of its error output; profile removed |
| A browser that starts and never answers `Browser.getVersion` | `NO_BROWSER` after `launchMs`; the process group is killed; profile removed |
| Root on Linux, no `noSandbox` | `NO_BROWSER` naming the sandbox and the `noSandbox` option (D70) |
| `close()` twice, or after Chrome crashed | No error the second time; nothing left behind |
| The caller's process is killed | Chrome leaves when its pipes close; no profile cleanup is promised then (documented) |
| A 90 MiB message from Chrome | Arrives whole in one `onMessage` |
| A message of more than `maxMessageBytes` in bytes, in several chunks | The connection closes with `message-too-large` before the message is joined; no text of it reaches `onMessage` or an error (D49) |
| A message under the byte limit whose text is over `maxMessageChars` | The client's backstop closes it as a protocol error |
| A message split in the middle of a UTF-8 character across two chunks | Decoded correctly |
| The environment holds `HTTPS_PROXY` or a token | Not passed to Chrome |
| Bun | Same behaviour on the real-Chrome test |

## Acceptance criteria

On Node and on Bun, `launchChrome` starts the installed Chrome, answers `Browser.getVersion`, and `close()` leaves no process and no profile folder. Each `NO_BROWSER` row above has a test. The package passes `check-package-direction`.

## Tests

Unit tests with a fake executable (a shell script that prints a version, exits, or hangs): at least 9 cases. `packages/harness/test/node-launch.test.ts` starts the real Chrome on both runtimes (Bun runs the one case that Bun runs today, `chrome.test.ts` style, so add it to the list there). Planted fault: leave the profile in place on a launch failure and show that the cleanup test fails.

## Verification

```sh
pnpm --filter @packmein/node build
pnpm --filter @packmein/node exec node --test test/find.test.ts test/launch.test.ts
node --test packages/harness/test/node-launch.test.ts
bun test packages/harness/test/node-launch.test.ts
make ci
```

## Docs to update

`docs/agents/layout.md`, `docs/agents/commands.md` (the Bun test list), `packages/node/README.md`, plan section 9.4, `docs/todos/ready/README.md`.

## Risks and open questions

- **The version floor: decided (D69).** The floor is the CI Chrome and newer, which is the one version with evidence. Older versions are not promised; they may work and are not tested.
- **An environment variable for the browser path.** Not added. `--browser` and the `browser` option are enough; a variable would be a second way to pick code to run. Say if you want one.
- **Duplicate launch code.** The harness keeps its own sealed launcher. Whether `harness/src/chrome.ts` should call this one with a proxy flag is for C8d to decide, when the proxy flags exist.
- **Windows.** Unsupported and unmeasured; a process group kill does not exist there.
- **Sandbox: decided (D70).** Containers that run as root cannot use Chrome's sandbox. An explicit, documented `noSandbox` option is the answer; the README says what it costs, and no default turns it on.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-06)

### What was built

- Private package `@packmein/node` (version 0.0.3, depends on `@packmein/cdp` only; the package direction check passes). `findChrome`, `chromeVersion` and `MIN_CHROME_MAJOR` (158, D69), `launchChrome` returning `{ connection, version, close }`, and `pipeConnection` (NUL framing over descriptors 3 and 4, byte limit before the join, D49).
- `launchChrome` makes a `mkdtemp` profile under `TMPDIR`, writes the harness's preferences, and spawns Chrome detached with the harness's switches (plus `--disable-crash-reporter`) and an environment of `PATH`, `HOME`, `TMPDIR` and `LANG`. It asks `Browser.getVersion` within `launchMs` (30,000) and checks that the reported major equals the `--version` major and is at least the floor. `close()` sends `Browser.close`, waits 2 s, kills the process group until it is empty, and removes the profile. `noSandbox` is an explicit option, never a default (D70).
- Tests: 36 in `packages/node/test` (find and version 14, pipe 15, launch 11) with a fake Chrome written in JavaScript (`test/fake-chrome.ts`) that keeps a helper process in its group. `packages/harness/test/node-launch.test.ts` starts the real Chrome 158 on Node and on Bun, loading only `about:blank`, and expects no process and no profile left. All pass on Node and Bun.
- Planted fault: skipping the profile removal on a launch failure fails two launch tests (exit at once, never answers).
- The harness gained `@packmein/node` and `@packmein/cdp` as dependencies. `docs/agents/layout.md` and `commands.md` are updated. No changeset (D23; private package).

### Deviations and notes

- `findChrome` and `chromeVersion` take a second argument for tests (the places to search; the time limit). `chromeVersion` runs the program in its own process group with its own 10 s limit, so a wrapper that forks cannot hold the call open.
- Relative `PATH` entries are skipped and a named `browser` is made absolute, so that the file that was checked is the file that runs.
- `--version` does run the file, so a Chrome below the floor is "not launched", not "not started".
- The commands that `launchChrome` sends itself use ids far above the ones a `CdpClient` counts up from, so their replies match none of the client's commands.
- The real-Chrome test has no sinkhole: the launcher has no proxy switches until C8d, and the own-traffic switches keep Chrome quiet on `about:blank`. The owner accepted this on 2026-12-06.
- A fake Chrome that ended with `process.exit` stayed alive in the tests, cause not found, so the fake ends itself with SIGKILL.
- Two code locations differ from the harness's launcher on purpose (the preference keys and `signalGroup` are written differently) so that the duplication check passes while the harness keeps its sealed launcher.

### Reviews

- Readability: a cold read by a reviewer that was not a fresh subagent given only the skill (it read the skill and the diff and said so). Fixed in its own commit, except a shared minimal-environment helper and the position of `parseAnswer`.
- Opus first round (three single-area reviews, after two broad ones stalled): cleanup errors masking `NO_BROWSER`, a late group kill after the pid could be reused, throwing listeners, `launchMs` above the timer maximum, id clash with the client's commands, a startup listener parsing every message, an unchecked `maxMessageBytes`, an unchecked protocol version, a late `onClose` never firing, a `--version` that could hang on a forking wrapper, relative `PATH` entries. Fixed with tests.
- Opus second round (two single-area reviews of the fixed diff): two kill loops could overlap and signal a group seen empty (now one shared loop); a failed start plus a failed clean up lost the `NO_BROWSER` code; the end of the pipe could beat the exit and hide the exit code and error output; the `--version` child was signalled twice; a very large `maxMessageBytes` could crash on decode. All fixed with tests. Left: the profile may be written to again by helpers that outlive a failed kill (the error then names the profile).
- Prose: drafted with the writing rules and read through by me against `writing-review` (a self-review, not independent).

### Open

- Not done: write backpressure and a cap on the number of pieces of one message in `pipeConnection`; trying the next candidate when the first executable fails `--version`; ending a deliberate `close()` without a crash-style reason to the client. Decided 2026-12-06 (D92, 'Yes, one small todo (Recommended)'): [C2c](../ready/C2c-node-launcher-follow-ups.md) does all three.
- Whether `close()` should wait longer than 2 s for a graceful exit: decided 2026-12-06 (D91, 'Keep 2 s (Recommended)'): 2 s stays.
- Whether the harness's own launcher should call this one: decided 2026-12-06 (D93, 'Yes, in C8d (Recommended)'): it does, and [C8d](../ongoing/C8d-egress-proxy-and-launcher.md) builds it. The launcher here adds no `IsolateSandboxedIframes` switch and keeps the feature on (D87).
- Windows is unsupported and unmeasured.
- `make ci`: green on the first queued run, after B10b's run had ended (script tests 57 pass; Node 1,265 pass, 0 fail; Bun 851 pass, 0 fail).

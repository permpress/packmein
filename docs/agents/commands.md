# Commands

`make help` is the source of truth. CI runs `make check-docs`, `make check-code`, `make test-static`, `make test-node` (in three shards) and `make test-bun`. Together they run the same checks as `make check` and `make test`, so a green `make ci` means the same checks passed locally.

| Command | What it runs |
|---|---|
| `make install` | `pnpm install --frozen-lockfile` |
| `make check` | `check-docs` + `check-code` |
| `make check-docs` | `scripts/check-todos.mjs` (board consistency), `scripts/check-doc-indexes.mjs` (every doc is indexed), `scripts/check-fact-log.mjs` (fact-check logs are well formed) |
| `make check-code` | Builds every package, then typechecks and imports them (build first: a package that imports another resolves it to `dist/`, which a clean clone lacks); then Biome lint, format and size limits, warnings included; then unused files, exports and dependencies (knip) and duplication (jscpd). Last, it rejects reference directives in `core`, package dependencies outside the plan, a publishable package whose tarball holds the wrong files, any other package that is not private, and licenses not on the allow list |
| `make test` | The script tests in `scripts/test/`, then package tests on Node and on Bun, one command each. Some package tests need Google Chrome |
| `make test-static` | The script tests, `node scripts/test-shard.mjs --check 3` (every package test file is in a Node shard or is one of the static tests) and `packages/browser/test/bundle.test.ts`. Build first |
| `make test-node SHARD=2` | The package tests of one of the three Node shards, as CI runs it. Build first. The file list comes from `scripts/test-shard.mjs`, and the recipe stops if the script fails or prints nothing, because `node --test` with no file runs every test |
| `make test-bun` | The package tests on Bun. Build first |
| `make fmt` | Biome formatting and safe lint fixes |
| `make todos` | Prints the derived todo board |
| `make doctor` | Verifies Node, pnpm and Bun against the pinned versions, and that `git` and `gh` exist |
| `make ci` | `install` + `check` + `test`: everything CI runs |

Do not run two `make ci` at once; the harness suites start many Chrome processes and time out under load.

`pnpm --filter @packmein/core build` emits a package's JavaScript and type declarations. `node --test` and `bun test` resolve `@packmein/*` imports to `dist/`, so on a fresh clone run `pnpm -r run build` before `make test` (`make ci` already builds in `check-code`).

`pnpm --filter @packmein/browser bundle` rebuilds `packages/browser/src/generated/injected.ts`, the two scripts that a host injects into a page. Run it after any change under `packages/browser/src` that the scripts include (all but `snapshot`-only helpers), and commit the result: `test/bundle.test.ts` fails on a stale file. esbuild's install script is denied in `pnpm-workspace.yaml` (`allowBuilds`), because pnpm 12 fails the install on an unreviewed build script and esbuild runs from its `@esbuild/*` binary without it.

## Browser tests need an installed Google Chrome

The offline and live-page tests start the Google Chrome found at its usual macOS or Linux path, headless, with a temporary profile that is removed afterwards. They never download a browser and never use your profile. Without Chrome they fail instead of skipping. `cdp-navigate.test.ts` also needs the `openssl` command, which it uses to make a throwaway self-signed certificate for its TLS case.

`test/offline-engines.test.ts` also opens files in Firefox and WebKit, the test builds of the pinned `playwright-core`. Install them once with `pnpm --filter @packmein/harness exec playwright-core install firefox webkit` (CI runs `scripts/install-browsers.sh`, which does this with system packages and retries); they land in Playwright's cache, not in the repository. Pass `engine: 'firefox'` or `'webkit'` to `checkOffline`; `UNOBSERVED` in `open-offline-engines.ts` lists what each engine's run cannot see.

## Node runs the browser tests, and Bun runs one of them

Node runs the test files in parallel, so several browsers run at once. Bun skips the tests that start Chrome, except the browser test in `chrome.test.ts`, the one in `node-launch.test.ts` (the browser starts, answers through its pipes and is cleaned up) and `node-endpoint.test.ts` (a Chrome started with a debugging port is connected to over a WebSocket, a context is made and disposed, and the browser keeps running). The last one starts its Chrome with `--remote-debugging-port=0`, the harness's own-traffic switches and a proxy that refuses connections, in a temporary profile. As of December 2026, with every test on both runtimes, the package tests took about as long on Bun as on Node: six minutes or more each on macOS. A new test that starts Chrome takes the `BROWSER_TEST` options from `offline-helpers.ts`. A test that holds a Chrome session opens it with `openLimitedSession` from `step-limit.ts`, so that a step that does not settle fails with its name, its limit and the load average instead of hanging the file. A shared session that lasts a whole file passes `timeLimitMs: FILE_SESSION_LIMIT_MS`, because the browser's default minute covers the whole session. A hook that closes more than one thing closes the rest in a `finally`: an open server keeps the test runner alive after the file has failed.

## The page walker's hostile pages take about four minutes

`packages/harness/test/snapshot-hostile.test.ts` opens about 30 attack pages in Chrome, several times each, four browsers at a time, and `snapshot-walk.test.ts` and `snapshot-text.test.ts` add a few minutes more. Run one alone with `node --test packages/harness/test/snapshot-walk.test.ts` after `pnpm -r run build`, and rebuild `@packmein/browser` first when you changed the scripts, because the harness reads them from `dist/`.

## The hostile cases run in four files

About 120 hand-written hostile pages go through `pack` in one sealed Chrome per file, then each released file is opened offline twice (with and without its policy), two files at a time. They are in `packages/harness/test/hostile-topics-1.test.ts`, `-2` and `-3`, about 150 seconds each alone on a CI runner; the bad-file and tampering tests are in `hostile.test.ts`, about 40 seconds. One file held them all and took 8 minutes alone on a runner, so sharding by file could not balance it: `hostile-topic-list.ts` says which topic runs in which file, and `hostile.test.ts` fails if a topic is in none or in two. Run one alone with `node --test packages/harness/test/hostile-topics-1.test.ts` from the repository root after `pnpm -r run build`. Each prints the Chrome version it used.

## The generated hostile pages run on every `make test`, and on a larger scale by hand

`packages/harness/test/hostile-fuzz.test.ts` builds seeded random pages, packs each one with the Chrome verifier and checks that nothing released is active. A refused page must leave the sink empty. A sample of released files is also opened offline three ways: with its policy, without it, and without it and without the frame sandboxes. Three variables set the size: `HOSTILE_SEEDS` (seeds 1 to N, default 300), `HOSTILE_LOADS` (files opened offline, default 16) and `HOSTILE_ONLY` (one seed; its file is opened only if `HOSTILE_LOADS` allows). A value that is not a whole number, or `HOSTILE_SEEDS=0`, fails the test instead of passing on nothing. A failure prints its seed and its faults at once, and a shrunk page for the first three at the end; replay a seed with `HOSTILE_ONLY=<seed> node --test packages/harness/test/hostile-fuzz.test.ts`. The long run is not part of `make ci`:

```sh
HOSTILE_SEEDS=10000 node --test packages/harness/test/hostile-fuzz.test.ts
```

## Node tests run in shards in CI

`scripts/test-shard.mjs 2/3` prints the test files of shard 2 of 3, one per line, from the same pattern as `make test`. It places the files named in `SLOW_TESTS` first, each into the shard with the least time so far, then every other file the same way, so a new test file lands in exactly one shard with no edit. `bundle.test.ts` is not in a shard: `make test-static` runs it. A shard with no file is an error, because `node --test` with no file would run every test. `make test-static` runs `--check`, so a build fails when a file is in no shard or two, or when `SLOW_TESTS` names a file that no longer exists. A new test file that takes more than about 30 seconds belongs in `SLOW_TESTS` with its time, or the shards drift out of balance; the check does not see balance. The number of shards is `NODE_SHARDS` in the `Makefile`, and the `shard` list of the `node` job in `.github/workflows/ci.yml` must have as many entries.

Tests in a shard must not rely on another test file having run: the shards run on separate machines.

## Draw fixture images and fonts with code

`pnpm --filter @packmein/harness assets` rewrites them from `packages/harness/src/assets.ts`. A test fails when a committed file differs from what the code draws, so edit the code, not the file.

## Pin tool versions in one place

`.nvmrc` holds the oldest Node major, `.bun-version` the Bun version, and `packageManager` in `package.json` the pnpm version. CI reads all three. Dependencies are exact, and `pnpm-workspace.yaml` refuses versions younger than seven days.

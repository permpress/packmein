# CI and release

## Principles

- CI calls the same `make` targets developers run.
- Three kinds of job run the code checks, on five `ubuntu-24.04` machines, not `ubuntu-latest`, so that the Playwright browsers install. Each installs pnpm and Node at the pinned versions (see [commands](commands.md)) and runs `make install`. `static` runs `make check-code` and `make test-static` (the script tests, the shard coverage check and the committed-scripts test). `node` is a matrix of three shards, each building the packages, printing the runner's Chrome version, installing the Firefox and WebKit test builds that the pinned `playwright-core` ships (every shard, because more than one test file opens them) and running `make test-node SHARD=<n>`. `bun` installs Bun, builds, starts Chrome once (a cold first start can outlast Bun's 5-second hook limit) and runs `make test-bun`. The jobs run in parallel, so a pull request waits for the slowest, about 7 minutes in the first green runs, instead of the sum, which was about 15. Billed minutes rise from about 19 to about 29 per run, because each job repeats checkout, install and build.
- **The browser install retries.** Each `node` shard (and the `test` job of `release.yml`) installs Firefox and WebKit with `scripts/install-browsers.sh`: up to three tries of 3 minutes each (`timeout`), inside the step's 10-minute limit, with apt told to retry a file and to give up on a silent mirror after 30 seconds. Why: on 2026-12-07 two runs (#47891335004, #47876075093) lost the whole 10 minutes in this step, and a successful install takes about a minute. The logs show `playwright-core install --with-deps` fetching about 190 Ubuntu packages (gstreamer and ffmpeg libraries) one at a time from the runner's apt mirror with pauses of 10 to 25 seconds, and never reaching the browser downloads. The builds are not cached: caching would not touch the apt step, and `actions/cache` is not in `actions.lock`. `scripts/test/install-browsers.test.mjs` tests the retry logic; whether it ends the stalls is not yet shown, because the stall is not reproducible on demand.
- **The shard rule:** every Node test file runs in exactly one shard, or in `static` (`bundle.test.ts`). `scripts/test-shard.mjs` splits the sorted file list and `make test-static` runs its `--check`, so a build fails when a file is in none, in two, or when a shard is empty. `NODE_SHARDS` in the `Makefile` and the `shard` list in `ci.yml` must match; a script test fails if they differ. [commands](commands.md) says how the split balances. `release.yml`'s `test` job keeps running `make ci` whole and must still set up every tool that these jobs do.
- **One aggregate gate job** (`gate`) is the only required status check in branch protection. Individual jobs can then change without editing the protection rule. `gate` needs every other job. `changes`, `docs` and `actions-lock` must succeed. `static`, `node` and `bun` must succeed when `changes` reports code changes, and are skipped only when it reports none (a documents-only pull request). The gate fails when a code job is skipped on a code change, or is failed or cancelled. `scripts/test/ci-gate.test.mjs` runs the gate's script on each case. A new job must be added to `gate`'s `needs`, or the same test fails.
- Force pushes to `main` are disabled in branch protection, with an empty bypass list (owner, 2026-12-03: "let's remove this force push").
- Permissions default to `contents: read`; a job asks for more only when it needs it.
- Concurrency cancels superseded runs on a PR. Releases are serialized and never cancelled.
- Every job has `timeout-minutes`.
- No retries in PR lanes: report flaky tests, do not hide them.
- Hangs are caught by the test runner's timeout, not by wall-clock assertions.

## Supply chain

- Pin actions: `gh actions-lock` records each tag's commit in `.github/workflows/actions.lock`, for `ci.yml` and `release.yml`. The `actions-lock` job of `ci.yml` verifies it on every pull request: it installs the extension with `gh extension install github/gh-actions-lock --pin v0.4.1` (the version it was tried with; raise it by hand, as Dependabot does not see it; a release is downloaded by tag with no checksum check, a gap we accept for a read-only check) and runs `gh actions-lock --verify`, the extension's frozen check for CI, which writes nothing and fails when a workflow and the lockfile disagree or a pinned tag has moved. The job has `contents: read` only, and `github.token` reads public repositories, which is all the check and the install need; the job is not tied to the `changes` filter, because an upstream tag can move on any pull request and the check is cheap. It can therefore turn `gate` red on an unrelated pull request, when the GitHub API is down or an action's tag has moved: that is the check working, so read its output before rerunning. A new action version is at least seven days old.
- Dependabot runs weekly for actions and npm with a seven-day cooldown, and `pnpm-workspace.yaml` sets the same minimum release age. It skips major updates of `@types/node`.
- Every audit or licence ignore carries a reason and a review date. A licence exception in `scripts/license-exceptions.json` also needs the owner's quoted yes.
- Workflows that handle untrusted PR code use `pull_request_target` only to read, never to run PR code; pass PR fields through `env:`, never `${{ }}` inside `run:`.
- Build with no secrets; deploy from `main` with the secrets.

## Releases

`.github/workflows/release.yml` releases from `main`. The owner has published `@packmein/core` by hand, and each later package also needs one publish by hand, following the [first publish guide](../guides/first-publish.md). The workflow publishes nothing until the owner configures the trusted publisher on npmjs.com.

### How a release runs

1. A change that users should see adds a changeset: `pnpm exec changeset` writes a file in `.changeset/`. Every `@packmein` package shares one version (the `fixed` group in `.changeset/config.json`), and the private harness is never versioned or published.
2. On each push to `main`, when `.changeset/` holds changesets, the `version` job opens or updates one "chore(release): version packages" pull request that raises the versions and writes each `CHANGELOG.md`. The changelog stays out of the tarball, because `files` lists only `dist` and `src`.
3. Merging that pull request pushes to `main` again. The `test` job (read-only permissions) runs `node scripts/release.mjs plan`, which lists each publishable package whose version the npm registry lacks and which this push set, and passes the answer on as its output `any`. If there is none, the `build` and `publish` jobs are skipped, the run is green and nothing is published. Otherwise `test`, on `ubuntu-24.04` like the code jobs of `ci.yml`, installs the Firefox and WebKit test builds with their system packages, prints the runner's Chrome version and runs `make ci`. Then `build`, on a fresh `ubuntu-latest` runner that installs no apt packages and no browser builds and runs no tests, runs `plan` again, `make install`, `node scripts/check-publishable.mjs` (the packed-file check that `make ci` already ran in `test`) and `node scripts/release.mjs pack`, which packs the listed packages with `pnpm pack`, and uploads the tarballs, which are therefore built again from the same commit and lockfile, not taken from the tested build. It plans again instead of receiving the plan from `test`, because nothing that the test job wrote then reaches a tarball or decides what is packed; the only thing it takes from `test` is the decision to run at all, and a wrong answer there can only stop a release. If the registry changed in between, `build` packs what is still missing, or nothing, and `publish` follows its own `any`. If `build` fails, "Re-run failed jobs" reruns `build` and `publish` and keeps the `test` result.
4. The `publish` job downloads the tarballs and runs `node scripts/release.mjs publish`. For each tarball it asks the registry again, then runs `npm publish --provenance`. A rerun after a partial publish therefore skips what went out, and a registry answer other than 200 or 404 stops the run.

Why `npm publish` and not `pnpm publish`: npm's trusted publishing page names only `npm publish`, and pnpm's publish page documents provenance under trusted publishing but not the identity-token exchange, so we do not rely on it. The job packs with `pnpm`, which adds the root `LICENSE`, and publishes that file with `npm` 11.5.1 or later; the job fails first if the runner's npm is older.

### Why the release workflow is built this way

- `permissions` default to `contents: read`. Only `publish` has `id-token: write`, and no job has any other write permission: the `version` job pushes and opens its pull request with the fine-grained token in the `RELEASE_PR_TOKEN` secret (contents and pull requests, read and write, on this repository only), so that the pull request starts CI.
- `publish` runs none of the repository's dependencies, tests or build: those run in `test` and `build`, which have no identity token to lose. It stores no npm token and no `NODE_AUTH_TOKEN`, so a failed exchange shows as an authentication failure. Our limit: code that runs in `build` could alter a tarball before it is uploaded. That is now only `pnpm install` and `pnpm pack` with the repository's dependencies; Ubuntu's apt packages and the browser builds that the pinned `playwright-core` downloads run in `test`, from which `build` takes only the decision to run. `test` can still write artifacts and caches in the run, so the `release` artifact upload must never set `overwrite: true`: a duplicate name then makes `build` fail instead of publishing another file. So the lockfile, the seven-day minimum release age and review of dependency updates protect the tarballs, and nothing else does.
- The `test` job must set up every tool that the code jobs of `ci.yml` do together, as `make ci` runs them all in one job; a tool added to one of those jobs is added to `release.yml` by hand, which is how the browsers were missed on the first release run.
- The workflow runs on `push` to `main` only, so a pull request from a fork cannot start it, and each job checks the repository name.
- One `release` concurrency group never cancels a running release. GitHub may replace a run that is still waiting with a newer one, so a version is published only by the run of the push that set it. A version that is missing from the registry but was set by an earlier push is skipped with a warning; rerun that push's run. Merging this workflow with the manifest at an unpublished 0.0.1 therefore publishes nothing.
- The script refuses to publish a version older than the registry's `latest`, which would move `latest` backwards.
- `make check-code` fails if `.changeset/config.json` is not public or leaves a publishable package out of the `fixed` group.

### What the owner must do

These are repository and npm settings, which agents do not change:

- The version pull request gets its CI from the token in the `RELEASE_PR_TOKEN` secret, which the owner made and stored. Turning on "Allow GitHub Actions to create and approve pull requests" is then not needed. Not yet tried: the first run on `main` shows whether `changesets/action` can push and open the pull request with this token while checkout keeps no credentials. The token expires on the date the owner chose; the `version` job fails when it does, and the owner makes a new one.
- Configure the trusted publisher on npmjs.com last, as the [first publish guide](../guides/first-publish.md) says, because it expires unless a publish succeeds within two days. Our reading: do it when the first version pull request is ready to merge. If the run of that merge fails before the publisher exists, rerun it from the Actions page once the publisher is set.

### The owner's words

- The owner's words, given without a question from us (2026-12-03): "We'll also set up the releases to be automatic when we get to that stage".
- Our reading (the owner may correct it): releases become automatic once the project starts releasing, and nothing is built before then.
- Asked whether releases may wait for a person's approval, as staged publishing does, the owner answered (2026-12-03): "the pipeline will perform releases".
- Our reading (the owner may correct it): CI publishes each release with nobody approving it. The plan therefore drops staged publishing. A bad version cannot be replaced under the same number, so the release checks must be able to stop it.
- Asked whether the `@packmein` npm scope is theirs, the owner answered (2026-12-03): "yes, packmein is mine. we'll need to set up the packages".
- Our reading (the owner may correct it): the owner holds the scope and does everything that needs the npm account. Agents make each existing package ready to publish. A planned package is still created only when its step starts, with no placeholder.
- The owner reported (2026-12-03): "publishing done".
- Our reading (the owner may correct it): the owner published `@packmein/core`. The registry, queried on 2026-12-03, lists versions 0.0.0 and 0.0.0-stage and not 0.0.1, which the manifest names. Which version the owner meant to publish is not known.

## `make check-code` checks what each package would publish

`scripts/check-publishable.mjs` lists the publishable packages and packs each one without uploading it. A tarball must hold the manifest, README, license, sources and built files, and nothing else. The sources ship because the source maps point at them. Every other manifest must stay private.

A source under `src/` counts as test code, and fails the check if packed, when its path matches one of these, in any letter case:

- A file name before `.ts`, or a folder name, is one of `test`, `tests`, `testing`, `spec`, `specs`, `bench`, `benchmark`, `benchmarks`, `fixture`, `fixtures`, `mock` or `mocks`.
- A file name before `.ts`, or a folder name, ends in one of those words after `.`, `_` or `-`, as in `page_spec.ts` or `page.fixture.ts`.
- A file or folder name starts with `test.`, `test_` or `test-`.
- A folder name starts and ends with two underscores, as in `__mocks__/`.

A real source may therefore not be named these ways: `openapi-spec.ts` fails too. Matching names is the limit of the check. `helpers.ts` or `pageTest.ts` passes, so keep test code out of `src/`.

A pull request that changes anything under `packages/` runs the code checks, Markdown included, because READMEs and sources ship.

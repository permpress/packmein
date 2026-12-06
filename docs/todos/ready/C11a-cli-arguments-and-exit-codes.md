# C11a: Create `@packmein/cli`: arguments, usage errors, exit codes and the report file

> **Decided 2026-12-05 (D71).** The owner chose 'Allow them (Recommended)': `--help`, `--version` and the viewport scale suffix (`WxH@S`) are accepted additions to plan 5.5, and plan 5.5 now lists them. The exit codes for `UNSUPPORTED_OPTION` and for an abort stay open.

> **Owner decision first.** `scripts/check-package-direction.mjs` lets `@packmein/node` import only `@packmein/cdp`. These todos assume the proposal in [C1a](../done/C1a-cdp-client.md): `cdp` re-exports the core names that `node` and `cli` need. If the owner prefers a core line in the `node` row of plan section 6, change this todo before claiming it.

| Field | Value |
|---|---|
| ID | `C11a` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.5, 5.4 and 9.4 (row C11a) |
| Depends on | C9b |
| ADRs | [0004](../../decisions/0004-split-packages-under-packmein-scope.md) |
| Branch | `feat/c11a-cli-arguments` |
| PR title | `feat(cli): parse the command line, map outcomes to exit codes, write the report` |
| Size | M (planned 300 lines with tests; it runs against a fake `capture`, so it needs no Chrome) |
| PR | — |

## Goal

Create the private package `@packmein/cli` and give it the command's front half. It turns argv into `CaptureOptions` and an output choice, and refuses wrong usage with exit code 64 and a message. It runs a `capture` function it is given, and turns the outcome into an exit code and the report file. The real capture and the `packmein` binary are C11b.

## Context

- Plan section 5.5, the whole of it:
  ```
  packmein <url> -o <file|-> [--no-js] [--cookies isolated|off] [--cookie-file f] [--profile dir]
    [--endpoint ws] [--browser path] [--viewport 1280x800] [--no-scroll] [--timeout 60s]
    [--form-text] [--media] [--fonts embed|local|omit] [--report f.json] [--allow-private-network]
  ```
  "Exit codes: 0 complete, 2 partial, 1 failed, 64 wrong usage." Plan section 6: arguments are parsed with `util.parseArgs`, no `commander`.
- `scripts/check-package-direction.mjs`: `cli` may depend only on `@packmein/node`. So the types the CLI needs (`CaptureOptions`, `Report`, `ErrorCode`, `PackmeinError`) must be re-exported by `@packmein/node`. This todo adds those re-exports.
- [H1](H1-real-page-runner.md) runs the route as a program and reads its exit code, the file and an optional report: `packmein {url} -o {out} --report {out}.json --timeout 50s --viewport 800x600`. It records an error name or `EXIT_<n>` and nothing else.
- `docs/guidelines/stop-and-ask.md` and plan 5.6: cookie values and tokens must not reach logs; the CLI prints no cookie file content.

## Scope

**In scope:** the package, `parseCommandLine(argv)`, `run(argv, io, capture)` with an injected `capture`, the exit-code table, the report file, the help text, tests with a fake `capture` and with captured stdout and stderr.

**Out of scope:** the real `capture` wiring, standard-output streaming, signals and the binary (C11b); a configuration file; environment variables (none are read: a second way to pass options); shell completion.

## Target files

| File | Change |
|---|---|
| `packages/cli/package.json`, `tsconfig.json`, `tsconfig.test.json`, `README.md` | (new) private package; one dependency, `@packmein/node` as `workspace:*` |
| `packages/cli/src/args.ts` | (new) `parseCommandLine` with `util.parseArgs` |
| `packages/cli/src/run.ts` | (new) `run(argv, io, capture)` and `exitCodeFor` |
| `packages/cli/src/duration.ts`, `viewport.ts` | (new) `60s`, `500ms`, `2m`; `1280x800` and `1280x800@2` |
| `packages/cli/src/help.ts` | (new) the usage text |
| `packages/cli/test/*.test.ts` | (new) |
| `packages/node/src/index.ts` | re-export the types and `PackmeinError` the CLI needs, plus `checkCaptureOptions(url, options)` (the same check as `capture`'s first step, without starting anything) |
| `docs/agents/layout.md`, `docs/agents/commands.md` | the package and how to run it |

## Steps

- [ ] `parseCommandLine(argv)` with `parseArgs({ strict: true, allowPositionals: true })`. One positional (the URL) and `-o`/`--output` are required. Everything else as in plan 5.5, plus `-h`/`--help` and `--version` (additions that every command has; they exit 0 and print to standard output).
- [ ] Mapping: `--no-js` to `javascript: false`; `--cookies off|isolated`, `--cookie-file f` and `--profile dir` each to the one `cookies` value; giving two of the three is wrong usage (the option takes one value). `--no-scroll` to `scroll: false`. `--viewport WxH` to `{ width, height }` and `WxH@S` to a scale (proposal; plan 5.5 shows only `WxH`). `--timeout D` to `timeouts.totalMs`. `--form-text` to `formText: true`. `--media` to `media: 'embed'`. `--fonts` to `fonts`. `--allow-private-network` to `allowPrivateNetwork: true`. `--endpoint` and `--browser` go to the node options and are exclusive.
- [ ] Limits on values: width and height 1 to 16,384; scale 1 to 4 (proposal); timeout 1 s to 1 h; every violation is wrong usage naming the flag. A URL is not validated here beyond being present; `checkCaptureOptions` does that and raises `INVALID_INPUT` or `UNSUPPORTED_OPTION`, which the CLI turns into exit 64 because nothing has started.
- [ ] `run`: parse; on usage error print one line plus "try --help" to standard error, exit 64. Call `checkCaptureOptions`. Call `capture` with the options, a file sink or a stream sink (C11b gives the real ones). Map the outcome: `status: 'complete'` to 0; `'partial'` to 2 (the file is written); a thrown `PackmeinError` or any other error to 1. Print the code and a one-line message to standard error. The message never holds a cookie value, a full address with a query, or page content.
- [ ] `--report f.json`: after a capture, write the `Report` as JSON (mode 0600; a new file or replace: a report of a logged-in capture is private). On failure write `{ "status": "failed", "code": "<ErrorCode or EXIT_1>" }` and nothing else, so that a failure report cannot leak an address or a message. Write the report on exit 2 as well. If the write fails, exit 1 and keep the output file.
- [ ] `-o -` and `--report -` together are wrong usage (two outputs on one stream).
- [ ] Help text states the exit codes.
- [ ] Tests with a fake `capture` that returns, throws each code and hangs.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| No URL, two URLs | 64 |
| No `-o` | 64 |
| An unknown flag, or `--timeout` with no value | 64, naming the flag |
| `--cookies off --profile d` | 64: one cookie source only |
| `--cookies maybe`, `--fonts big`, `--viewport 0x0`, `--viewport 99999x1`, `--timeout 0` | 64, naming the value |
| `--endpoint ws://x --browser /usr/bin/chrome` | 64 |
| `--no-js --no-scroll --viewport 800x600@2 --timeout 50s` | The right `CaptureOptions` (checked on the object) |
| `--help`, `--version` | 0, text on standard output, nothing else |
| `capture` returns `complete` | 0 |
| `capture` returns `partial` | 2; the file and the report are written |
| `capture` throws `NO_BROWSER`, `NAVIGATION`, `BLOCKED_ADDRESS`, `TIMEOUT_NO_SNAPSHOT`, `UNSAFE_OUTPUT`, `ABORTED` | 1; the code on standard error; with `--report` the failure report has that code |
| `capture` throws a plain `Error` | 1; code `EXIT_1` in the failure report |
| `checkCaptureOptions` throws `UNSUPPORTED_OPTION` (such as `--form-text` before the forms todo) | 64 with the option names |
| An error message that contains `?token=abc` or a cookie value | Neither appears on standard error or in the report |
| `--report` to a folder that does not exist | 1 after the capture; the output file is kept |

## Acceptance criteria

Every flag of plan section 5.5 is accepted, mapped and tested. The exit codes are 0, 2, 1 and 64 as the plan says, and nothing else. No output holds a planted secret. `cli` imports only `@packmein/node`.

## Tests

`packages/cli/test` with a fake `capture`: at least 25 cases (the table, one per flag, one per exit code). Planted fault: map `partial` to 0, and show that the exit-code test fails.

## Verification

```sh
pnpm --filter @packmein/cli build
pnpm --filter @packmein/cli exec node --test test/args.test.ts test/run.test.ts
bun test packages/cli/test
make ci
```

## Docs to update

`packages/cli/README.md` (the flags and exit codes), `docs/agents/layout.md`, `docs/agents/commands.md`, plan section 5.5 (add `--help`, `--version` and `@S`; done with D71), plan section 9.4.

## Risks and open questions

1. **Additions to plan 5.5: decided (D71).** `--help`, `--version` and the viewport scale suffix are allowed, and plan 5.5 lists them.
2. **`UNSUPPORTED_OPTION` is exit 64** (proposal). The plan names 64 "wrong usage" and does not say where an option the route cannot honour falls. The alternative is 1.
3. **Exit code for an abort.** A signal gives `ABORTED` and exit 1 here. Unix convention is 130 or 143. The plan lists four codes only. Proposed: keep 1.
4. **`--media` takes no value** in the plan's line. It maps to `embed`; there is no flag for `poster` since that is the default.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

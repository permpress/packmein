# C9b: `capture(url, options)`: the whole Node and Bun route, end to end

> **Decided 2026-12-06 (D127, D130, D133, D134).** D127, 'Internal, carried by losses (Recommended)': C6a's miss reasons stay internal, and this todo's losses carry them to the report. D130, 'Yes, share it in C9b (Recommended)': `pack` and the Chrome verifier run under the capture's deadline. D133, 'Fold into C9b/C2c review (Recommended)': review the 10 s registration timeout that can leave an early script on the caller's tab. D134, 'Add to C9b's tests (Recommended)': add a test that aborts inside the verifier, which C5a's abort test does not reach.

> **Added 2026-12-07 (D138).** The owner chose 'Yes (Recommended)' on C7a's note. C7a ([PR #87](https://github.com/permpress/packmein/pull/87)) was unmerged when this note was written, so its record may not be in `done/` yet. Take the cookie policy from `launched.cookies`, which `launchChrome` returns. Run `requireNoStoredCookies` after the wait, and take the `storage-disabled` loss from `policy.losses`. Add an end-to-end test where `cookies-stored` fails a capture: C7a tested only the policy and the check, not a capture.

> **Owner decision first.** `scripts/check-package-direction.mjs` lets `@packmein/node` import only `@packmein/cdp`. These todos assume the proposal in [C1a](../done/C1a-cdp-client.md): `cdp` re-exports the core names that `node` and `cli` need. If the owner prefers a core line in the `node` row of plan section 6, change this todo before claiming it.

| Field | Value |
|---|---|
| ID | `C9b` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.2, 5.3, 5.4 and 9.4 (row C9b) |
| Depends on | C2b, C4, C5b, C5c, C6b, C7a, C8d, C9a |
| ADRs | None |
| Branch | `feat/c9b-node-capture` |
| PR title | `feat(node): capture a page through Chrome into one verified file` |
| Size | M (planned 300 lines; it mostly joins finished pieces, so most of the review is the order of cleanup) |
| PR | — |

## Goal

Join the pieces into the route of plan section 5.1. Find or connect to Chrome, open a new isolated context, attach to every frame, navigate, wait, scroll, resolve closed shadow roots (C5c), copy state, and fetch bytes from Chrome. Then pack in the host with a verifier that runs in that Chrome. `capture(url, options)` returns the report and the file, or writes the file to a sink after verification. It names every failure with a code from plan section 5.4.

## Context

- Plan section 5.3: `@packmein/node: capture(url, options)` and the options table. Section 5.4: the report and the error names. Section 5.2: nothing is released before verification passes; a caller that streams output receives it only after verification.
- `packages/core/src/pack.ts`: `pack(items, { verify, sink, spool, route, version, losses, url, finalUrl, options, getters, flags })`. It sets `stopReason: 'finished'` always and copies `url` as given; the route needs to set its own stop reason, which C3 and C4 produce (`settled`, `load-timeout`, `settle-timeout`, `scroll-limit`). A scroll stop is the stop reason only when the wait settled; an earlier timeout wins.
- The finished todos: C2a and C2b (browser), C3 and C4 (waiting and scroll), C5a, C5b and C5c (capture), C6a and C6b (bytes), C7a (cookies), C8d (egress), C9a (spool and sinks). `packages/harness/fixtures/`: `text`, `frames` and others have a `chrome` expectation.
- The in-page rows of 9.2 that are done at the time of claiming (styles, resources, forms, media and fonts) decide which options this route can honour (see Steps).

## Scope

**In scope:** `capture`, its option check (`UNSUPPORTED_OPTION` with names), cleanup order, error mapping, the report fields this route owns (`route: 'chrome'`, `stopReason`, `finalUrl`, scrubbed `url`), `signal`, the time budget, tests on the fixtures on Node.

**Out of scope:** cookie file and profile (C7b), which plug into the same option check later; large-output verification in Chrome (C10 replaces the verifier's single message); the CLI (C11a, C11b); fixtures on Node 26 and Bun (C12).

## Target files

| File | Change |
|---|---|
| `packages/node/src/capture.ts` | (new) `capture`, `NodeCaptureOptions`, `CaptureResult` |
| `packages/node/src/options.ts` | (new) `unsupportedOnNode(options)` |
| `packages/node/src/errors.ts` | (new) `codeFailure(error)`: maps what the lower layers throw to a `PackmeinError` or leaves a non-coded error alone |
| `packages/node/src/address.ts` | (new) `scrubAddress(url)` |
| `packages/core/src/pack.ts`, `index.ts` | `PackOptions.stopReason?: string`, copied into the report; test in core |
| `packages/node/src/index.ts` | exports |
| `packages/node/test/capture-options.test.ts`, `capture-errors.test.ts`, `address.test.ts` | (new) |
| `packages/harness/test/node-capture.test.ts` | (new) the fixtures through `capture` on Node |
| `docs/agents/layout.md`, `packages/node/README.md` | the route and its options |

## Steps

- [ ] Define the options (a proposal): `NodeCaptureOptions extends CaptureOptions` with `browser?: string`, `endpoint?: string`, and `output?: { file: string } | { sink: Sink }`. `capture` returns `Promise<{ report: Report; bytes?: Uint8Array }>` with `bytes` present only when `output` is absent (memory sink; refuses above `limits.totalBytes`).
- [ ] `unsupportedOnNode(options)`: return names of options the route cannot honour yet. Check, at claim time, what the in-page rows delivered. Today's expectation (proposal): `formText: true` is unsupported until the forms todo; `media: 'embed'` and `fonts` other than `embed` until their todos; `cookies` of `off` and `{ profile }` with an endpoint (C2b); and `cookies` of `{ file }` and `{ profile }` until C7b removes them from the list. With `endpoint` and `allowPrivateNetwork` not `true`, raise `UNSUPPORTED_OPTION` until C8d says how the policy applies to a supplied browser. Raise `UNSUPPORTED_OPTION` with every name, not just the first. Never ignore an option.
- [ ] Order of work:
  - Validate the URL (`http:` and `https:` only) and options.
  - Check the signal.
  - Start the egress proxy (C8d).
  - Launch or connect (C2a, C2b).
  - Create the context and apply cookies (C7a), taking the policy from `launched.cookies` (D138).
  - Open the page with its settings (C3) and the early script (C5a).
  - Navigate and wait.
  - Scroll if wanted (C4).
  - Capture frames (C5b) and closed roots (C5c).
  - Build the `FetchResource` hook (C6a, C6b).
  - Run `pack` with the Chrome verifier into the chosen sink.
  - Return.
- [ ] Cleanup in reverse order in one `finally`: discard the sink if verification did not pass, release the spool, dispose the context, close the browser (when it is ours), stop the proxy, remove the temporary folders. A failing step does not stop the others; errors join as `AggregateError`, the first one reported.
- [ ] Error mapping: C2a and C2b failures to `NO_BROWSER`; navigation failures to `NAVIGATION`; policy refusal of the document to `BLOCKED_ADDRESS` (C8d); no committed document by the deadline to `TIMEOUT_NO_SNAPSHOT`; `pack`'s failures stay `UNSAFE_OUTPUT` or `INVALID_INPUT`; the signal to `ABORTED`. An error outside the list stays a plain `Error` (the CLI exits 1 for it, C11a).
- [ ] The time budget: `totalMs` (C3's default) covers the whole call from launch to the sink; each phase gets what is left, and the last quarter is kept for fetching and packing (proposal, C13 measures).
- [ ] `scrubAddress`: remove the user name and password, and the parameters named `token`, `key`, `session`, `sid`, `auth`, `code`, `password` and `secret`, from every URL that reaches the report: `url`, `finalUrl`, `resources[].url` and the URLs in loss details (plan 5.6, "Addresses"). H1 uses the same list for its page list. If the in-page rows already put a scrubber in core, use it instead and delete this one.
- [ ] Report: `route: 'chrome'`, `stopReason` from C3 and C4, `getters: 'isolated'`, version from the package's `package.json`.
- [ ] Tests: the fixtures `text`, `frames`, `shadow`, `shadow-closed`, `bytes` (via a `fetchResource` that the resources todo decides), `lazy`, with scores equal to their `saved.html` where the in-page todos allow, and the error cases below.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `capture('ftp://x/')`, `file:///etc/passwd`, `javascript:...`, a URL with spaces | `INVALID_INPUT`; no browser starts |
| One supported option (`viewport`) plus two unsupported ones | `UNSUPPORTED_OPTION` naming both unsupported options; no browser starts |
| `endpoint` set, `allowPrivateNetwork` not `true` | `UNSUPPORTED_OPTION` until C8d decides |
| No Chrome installed | `NO_BROWSER`; nothing left behind |
| A refused document address | `BLOCKED_ADDRESS`; the browser is closed |
| A page that loads past the deadline with no document | `TIMEOUT_NO_SNAPSHOT` |
| A page that loads, then times out in the settle wait | A file, `status: 'partial'`, `stopReason: 'settle-timeout'` |
| The signal aborts during each phase (launch, navigate, scroll, walk, fetch, pack) | `ABORTED`; no process, folder or spool left |
| The sink throws | The error is reported; cleanup completes; the partial output is discarded |
| `output: { file }` and a verification failure | `UNSAFE_OUTPUT`; no file at the path |
| `url` with `?token=abc` and `user:pw@` | `report.url` and `finalUrl` hold neither; the page is still captured with the real address |
| A redirect to an address with a token | `finalUrl` scrubbed |
| Two captures at once in one process | No cross-talk; two browsers or two contexts, two proxies |
| `capture()` called after a failed capture in the same process | Works; no state kept |

## Acceptance criteria

`capture()` produces for each fixture a file that passes the offline check and meets its `chrome` expectation, with `route: 'chrome'`. After any outcome no Chrome process, proxy, folder or spool remains (the test lists processes and folders). The option list that the route refuses is written in the README.

## Tests

`packages/node/test` (options, errors, address: at least 15 cases) and `packages/harness/test/node-capture.test.ts` (at least 10 cases). Fixtures need `allowPrivateNetwork: true` because they live on loopback: the test sets it and says why. Planted fault: skip the cleanup of the browser process after an error, and show the leak test fails. Proxy cleanup is tested in C8c, where the policy is on.

## Verification

```sh
pnpm --filter @packmein/node exec node --test test/capture-options.test.ts test/capture-errors.test.ts test/address.test.ts
node --test packages/harness/test/node-capture.test.ts
make ci
```

## Docs to update

`packages/node/README.md`, `docs/agents/layout.md`, plan sections 5.3 and 5.4 only if a name changed, plan section 9.4. No changeset (D23).

## Risks and open questions

1. **The shape of the return value.** Plan section 5.3 names `capture(url, options)` and nothing more. `{ report, bytes? }` with an `output` option is a proposal. A stream-returning variant waits for the CLI's needs (C11b).
2. **Robots and identification.** Plan section 5.6 says automated capture honours robots rules and identifies itself. This route identifies itself through the user-agent token (C3) and does not read `robots.txt`: a person who runs it on one address is not a crawler. [H1](H1-real-page-runner.md) checks robots outside the route. Whether `capture()` should offer a robots check is the owner's call.
3. **A failure with no code.** `hook-missing` (C5a) and `cookies-stored` (C7a) have no name in plan section 5.4. They surface as plain errors with a reason until the owner adds codes.
4. **Option check against moving todos.** The unsupported list depends on which in-page todos are merged when this is claimed; the claiming PR recomputes it.
5. **`stopReason` in core.** Adds a field to `PackOptions` (public surface; no changeset, D23).

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

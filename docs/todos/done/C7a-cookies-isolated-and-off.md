# C7a: Cookies `isolated` and `off` on a Chrome that packmein starts

> **Decided 2026-12-05 (D72).** The owner chose 'Plain failure with the reason, exit 1 (Recommended)': a capture that cannot keep the cookies option fails with the reason in its message and exits 1. No new error code is added for it; whether the failure gets a public name such as `cookies-stored` is part of the open question on the codes `hook-missing` and `cookies-stored` (see C9b).

| Field | Value |
|---|---|
| ID | `C7a` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.3, 5.4, 9.3 (D17) and 9.4 (row C7a) |
| Depends on | C2a, C3 |
| ADRs | None |
| Branch | `feat/c7a` |
| PR title | `feat(node): support cookies isolated and off on a launched Chrome` |
| Size | M (planned 250 lines with tests) |
| PR | — |

## Goal

Make two of the four `cookies` values work. `isolated` (the default) is a new browser context for each capture, cookies allowed, discarded at the end. `off` means Chrome sends no `Cookie` header and stores no cookie, for any request or script (decision D17), and only in a Chrome that packmein starts. The report says what `off` costs.

## Context

- Plan section 5.3: "With `cookies: 'off'`, Chrome sends no `Cookie` header and stores no cookie ... packmein writes a profile preference before launch, so page storage and service workers stop working, and the report says so. With a supplied endpoint ... the option raises `UNSUPPORTED_OPTION`." D17: "no cookie is sent or stored, in a browser packmein starts; elsewhere it is unsupported."
- [E3](../../research/capture-engine/byte-retrieval.md), "Cookies off needs a launch preference": of nine candidates, only the profile preference `profile.default_content_setting_values.cookies = 2` in `Default/Preferences` and Chrome's settings page worked (0 of 24 requests carried a cookie, 0 stored). `Emulation.setDocumentCookieDisabled`, `Network.setCookieControls`, empty `Cookie` headers, `Fetch` interception and storage-access denial all failed. The preference worked inside `Target.createBrowserContext` too.
- E3: with cookies blocked, `localStorage`, `sessionStorage` and Cache API threw `SecurityError`, IndexedDB failed, service workers did not register, and BBC News showed 129 characters of main text instead of about 7,500. The Guardian kept its text but requested far fewer resources. Not tested: HTTPS, HTTP/2, partitioned cookies, other Chrome versions.
- C2a's launcher writes `Default/Preferences` already; this todo adds one key to it.

## Scope

**In scope:** a new context per capture for `isolated`; the preference for `off`; a check, after the page loads, that the profile holds no cookie; the loss that records page storage and service workers being unavailable; `UNSUPPORTED_OPTION` for `off` on an endpoint (C2b has the check, this todo wires the message); server-side tests of both modes.

**Out of scope:** cookie file and profile (C7b); the settings-page method (private, can break in any release; not used); HTTPS and partitioned cookies (listed as untested).

## Target files

| File | Change |
|---|---|
| `packages/node/src/launch.ts` | `cookies: 'off'` adds the preference before launch |
| `packages/node/src/cookies.ts` | (new) `cookiePolicy(options)`: what the launcher and the context need |
| `packages/cdp/src/cookie-check.ts` | (new) `storedCookies(session)`: `Storage.getCookies` for the context |
| `packages/core/src/report.ts`, `losses.ts`, `index.ts` | the code `storage-disabled`, classified `false` (informational: the file is `complete`; D27) |
| `packages/core/test/report.test.ts` | the classification test |
| `packages/node/test/cookies.test.ts` | (new) |
| `packages/harness/test/node-cookies.test.ts` | (new) real Chrome against a request-logging server |
| `packages/harness/src/server.ts` | a route that sets cookies, one that logs request cookies, and a script-written cookie page, if absent |

## Steps

- [ ] `isolated`: each capture opens its own context (C1b `createContext`), which keeps cookies in memory for the context and drops them at disposal. Nothing is read from or written to a profile on disk beyond Chrome's own temporary one, removed at close.
- [ ] `off`: the launcher writes `profile.default_content_setting_values.cookies: 2` into the fresh profile's `Default/Preferences`, next to the harness-derived preferences of C2a. The same profile preference covers every context in that browser.
- [ ] After navigation and the wait, call `Storage.getCookies` for the context. With `off` a non-empty answer raises `CdpError('cookies-stored')`, which C9b reports as a failed capture (see the risks), because the option was promised.
- [ ] Add the loss `storage-disabled` with a `detail` that says: "page storage, the Cache API and service workers are unavailable with cookies off, so the page may have rendered differently". Added whenever `off` is used, whether or not the page tried them (proposal: always, because we cannot know what the page would have done).
- [ ] With a supplied endpoint, `off` is `UNSUPPORTED_OPTION` (C2b's `unsupportedForEndpoint`); add the message text and a test here.
- [ ] Do not use `Emulation.setDocumentCookieDisabled`, `Network.setCookieControls` or header tricks; a comment cites the E3 table so nobody retries them.
- [ ] Server-side tests, as E3 did. Seed cookies for the fixture origins first, by a response, because a clean profile has none. Then load a page that makes subresource, redirect, frame, worker, beacon and script cookie writes. Count the `Cookie` request headers and `Set-Cookie` responses that the server saw.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `isolated`, a page that sets a cookie | The next request in the same capture carries it; a second capture does not |
| `isolated`, two captures at once | Cookies do not cross |
| `off`, any page | The server logs zero `Cookie` request headers; `Storage.getCookies` is empty; the profile's cookie store is empty after close |
| `off`, a page whose script writes `document.cookie` | Nothing stored; no error in the capture |
| `off`, a page that uses `localStorage` | It throws inside the page; the capture goes on; the report has `storage-disabled` |
| `off`, a service worker page | The worker does not register; the report has `storage-disabled` |
| `off`, a cross-origin frame that sets a cookie | Nothing stored, and nothing sent |
| `off`, the isolated context | The same result as the default context (E3 measured both) |
| `off`, with an endpoint | `UNSUPPORTED_OPTION` naming `cookies: 'off'` |
| `off` combined with a persistent profile | Impossible: `cookies` takes one value (the type says so); a test shows the type error |
| The preference file cannot be written | `NO_BROWSER`-class launch failure with the reason; nothing launched without it |
| Chrome ignores the preference in a newer version (the server sees a cookie) | The capture fails with `cookies-stored` rather than returning a file that breaks the promise |

## Acceptance criteria

In the real-Chrome test, with `off`, the server logs no cookie in either direction across the full E3 page, and with `isolated` the control run logs them (so the test can fail). The loss list holds `storage-disabled` exactly when `off` was used. C9b's tests check that the report keeps the file `complete`.

## Tests

`packages/node/test/cookies.test.ts` (at least 4 policy cases) and `packages/harness/test/node-cookies.test.ts` (at least 8 cases). Planted fault: skip the preference, and show that the zero-cookie test fails (this is the control that proves the server sees cookies).

## Verification

```sh
pnpm --filter @packmein/node exec node --test test/cookies.test.ts
node --test packages/harness/test/node-cookies.test.ts
make ci
```

## Docs to update

`packages/node/README.md` (the definition of cookies off, with its cost), `packages/core/README.md` (the loss code), plan sections 5.3 and 9.4 if the wording moves.

## Risks and open questions

- **An error name for a broken promise: decided (D72).** A plain failure with the reason, exit 1. The internal `cookies-stored` name used above is a reason for the message, not a public code.
- **Untested.** HTTPS, HTTP/2, partitioned cookies, third-party blocking differences and other Chrome versions. The first real-page run (C14) is the first test beyond local HTTP.
- **Rendering loss.** Pages render differently with cookies off (BBC News in E3). A capture with `off` can therefore score low on the real-page gate; that is the option working, not a fault.
- **The preference is private behaviour.** `default_content_setting_values` is a Chrome profile key, not a documented API. A Chrome update may change it; the post-load check above is the guard.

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

- `cookiePolicy(cookies)` in `packages/node/src/cookies.ts` returns a frozen policy: the profile preferences, `expectsNoCookies` and the losses. `'off'` gives `profile.default_content_setting_values.cookies = 2` and the loss `storage-disabled`, always. `'isolated'` and the default give nothing, because each capture has a context of its own (`createContext`, C1b). `{ file }` and `{ profile }` raise `UNSUPPORTED_OPTION` until C7b, and any other value raises `INVALID_INPUT`. A comment cites the research page, so no one repeats the methods that failed.
- `launchChrome({ cookies })` writes the preferences next to the launcher's own before it spawns Chrome, and returns the policy it used as `cookies`. A failed write is `NO_BROWSER` with the reason, and nothing starts.
- `requireNoStoredCookies(client, context)` and `storedCookies` in `packages/cdp/src/cookie-check.ts` ask `Storage.getCookies` for the context. A cookie raises `CdpError('cookies-stored')`, naming domains only. The error kind is internal (D72).
- Core: the loss code `storage-disabled`, informational, so the file stays `complete`.
- `connectEndpoint` refuses `cookies: 'off'` with a message that says why, and refuses a misspelt value (`requireCookiesShape`).
- Tests: 5 in `cookies.test.ts` plus 2 added, 4 new in `launch.test.ts`, 1 in `endpoint.test.ts`, 5 in `cdp/test/cookie-check.test.ts`, 1 in `core/test/report.test.ts`, and 11 real-Chrome cases in `packages/harness/test/node-cookies.test.ts`. Two isolated controls (the full page and the default context) show the server logging cookies on seven paths, so the zero-cookie tests can fail.
- Planted fault, run once: an empty preference. The zero-cookie test failed with the server logging cookies. The fault was removed.
- The injected bundle was regenerated in its own commit, because core's `LOSS_CODES` is in it.
- No changeset (D23; private packages).

### Deviations and notes

- `storedCookies` takes the client and the context, not a session: `Storage.getCookies` is a browser-level command that names a context.
- The site that logs cookies is `request-site.ts` (it gained `cookieRequests()` and header arrays), not `server.ts`. The sealed Chrome of the harness gained a `preferences` option, so the test passes the product's own preference. C8d will move that launcher onto `launchChrome` (D93).
- Nothing calls `requireNoStoredCookies` or reads `policy.losses` in a capture yet, because the capture route is C9b. The rows "the report has `storage-disabled`", "the capture goes on" and "the capture fails with `cookies-stored`" are tested on `cookiePolicy` and on the check, not through a capture. C9b should take the policy from `launched.cookies`.
- "The profile's cookie store is empty after close" is not tested. Chrome writes its cookie file lazily and the harness removes the profile on exit, so a check on disk would pass even for a Chrome that kept cookies. `Storage.getCookies` empty is the evidence.
- The `writeFile` failure test mocks `node:fs/promises`, so it is skipped on Bun.
- Preferences are merged one level deep: a top-level key of the extra preferences replaces the launcher's. The code comments say so.
- The check sees cookies that still exist when it runs. A cookie set and deleted before it would escape. The README says so.

### Reviews

- Opus first round, two single-area reviews (production code, tests). Fixed: the policy returned by the launcher so a capture need not recompute it, frozen shared policies, a misspelt value accepted by `connectEndpoint`, a control that did not cover the frame, beacon, service worker and session storage, a 10 s poll in the page wait, a beacon race, the default-context case with no control and a race, and a favicon that broke a count. Not fixed: the cookie file on disk (above) and the end-to-end capture rows (C9b).
- Readability: a fresh subagent given only the diff and the skill. Fixed in its own commit: plan IDs in comments, a wrong error code in a doc comment, a parameter that took more than it used, shadowed and unclear test names. Left: the `REASONS` lookup in `unsupported.ts`.
- Opus second round, independent: `connectEndpoint` silently dropped a cookie file (now `UNSUPPORTED_OPTION`, as in `launchChrome`); the shape check let `{ profile, off }` through (now exactly one key); a bad value was masked by the sandbox check; the default-context test could pass before the page committed and its poll loops never stopped; two wrong statements about E3. All fixed. Left: the `writeFile` mock covers the whole process while it runs (safe today).
- Prose: drafted with the writing guidelines. An independent fresh subagent ran `writing-review`; its fixes (shorter sentences, one term for each thing, a next step in two error messages, one copy of the limit of the check) are in the last commit. Its advice to split the long rows of `layout.md` is left to the owner.

### Open

- Not tested: HTTPS, HTTP/2, partitioned cookies, third-party blocking differences, other Chrome versions, and Bun for the real-Chrome file (it runs on Node, as the other browser tests do).
- `make ci`: not run locally. The GitHub `code` job (the full `make ci` with Bun) is the gate; the pull request says what it showed. `pnpm run check-code` passed before every push, and each new test file passed on Node on its own (`node-cookies.test.ts` 11 of 11, `cookies`, `launch`, `endpoint` and `cookie-check` unit files); `cookies.test.ts` and `launch.test.ts` also passed on Bun.

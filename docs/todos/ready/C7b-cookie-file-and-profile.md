# C7b: Cookies from a file, and a dedicated browser profile

> **Decided 2026-12-05 (D75).** The owner chose 'No, dedicated profiles only (Recommended)': `profile` always means a dedicated profile. No test, no manual check and no option points packmein at a copy of a person's own profile. The cookie file format stays open.

> **Added 2026-12-07 (D144).** The owner chose 'Leave until C7b (Recommended)' on C7a's open point: `connectEndpoint` does not return the cookie policy yet, because an endpoint takes neither `off` nor a file or profile. If this todo gives an endpoint a cookie option that needs the policy, `connectEndpoint` returns it then, as `launchChrome` does in `launched.cookies`.

| Field | Value |
|---|---|
| ID | `C7b` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.3, 5.6 and 9.4 (row C7b) |
| Depends on | C7a, C2b, C9b |
| ADRs | None |
| Branch | `feat/c7b-cookie-file-and-profile` |
| PR title | `feat(node): support cookies from a file and a dedicated profile` |
| Size | M (planned 300 lines with tests) |
| PR | — |

## Goal

Make the other two `cookies` values work: `{ file }` loads cookies from a file into the capture's context, and `{ profile }` runs Chrome on a dedicated profile directory that keeps its state between runs. Both are logged-in captures, which the plan calls private (section 5.6). Neither touches the user's own Chrome profile.

## Context

- Plan section 5.3: "Cookie file: Yes (driving Chrome and without a browser); Browser profile: Node and Bun only"; "Chrome since version 136 will not be driven on a user's default profile, so `profile` means a dedicated one." Section 5.6: "a logged-in capture is private"; "Addresses: credentials and known token parameters are removed from the recorded source address".
- C7a: the context and launch changes this builds on. C2b: an endpoint cannot take a profile. C9b: the route that carries the options.
- The cookie file format is not in the plan. The CLI flag is `--cookie-file f` (5.5).
- `docs/guidelines/stop-and-ask.md`: using a credential, or a real profile of the owner, needs the owner's typed yes. Tests here use fixture cookies and a temporary profile only.

## Scope

**In scope:** a cookie file parser; applying cookies to the context before navigation; the profile option's checks and lifecycle; the rule that cookie values never reach the report, errors or logs; tests.

**Out of scope:** exporting cookies from a user's browser (the user does it with whatever tool they trust); reading Chrome's cookie database; keychain access (Chrome runs with `--use-mock-keychain`); HTTP authentication.

## Target files

| File | Change |
|---|---|
| `packages/node/src/cookie-file.ts` | (new) `readCookieFile(path)` and the parser |
| `packages/node/src/profile.ts` | (new) `checkProfileDirectory(path)`, `defaultProfileDirectories()` |
| `packages/node/src/launch.ts` | accept `profileDirectory`; skip the temporary profile and its removal |
| `packages/cdp/src/cookies.ts` | (new) `setCookies(context, cookies)` through `Storage.setCookies` |
| `packages/core/src/report.ts`, `losses.ts`, `index.ts` | the code `cookie-skipped`, classified `false` (informational) |
| `packages/core/test/report.test.ts` | the classification test |
| `packages/node/test/cookie-file.test.ts`, `profile.test.ts` | (new) |
| `packages/harness/test/node-cookie-file.test.ts` | (new) real Chrome with the logging server |

## Steps

- [ ] **Format (proposal).** Accept the Netscape `cookies.txt` format that curl and many browser extensions write (seven tab-separated fields, `#HttpOnly_` prefix for HttpOnly, `#` comments). Reject anything else with `INVALID_INPUT` that names the line number, never the content. A JSON format (Playwright's `storageState`) is a possible second; it needs the owner's choice (see the risks).
- [ ] Parse limits: file at most 1 MiB, at most 2,000 cookies, each field at most 4,096 characters; a larger file is `INVALID_INPUT`.
- [ ] Reject a cookie that is not safe to send: a `Secure` cookie is kept as `secure`; a domain that is a public suffix alone is not checked by packmein (Chrome refuses such cookies itself, and the stack has no public suffix list). Loopback and IP-address domains are kept, because the fixtures live there. Skipped cookies are listed in the report's loss `cookie-skipped` as a count only (informational code, classified `false`).
- [ ] Apply with `Storage.setCookies({ cookies, browserContextId })` before the first navigation. An expired cookie is dropped by Chrome; count it.
- [ ] **Secrets.** Cookie values are secrets (5.6). Keep them out of error messages, the report, debug output and the process title. The report holds the count and the file's base name only. A test captures all output of a failing capture and asserts a planted value is nowhere in it.
- [ ] **Profile.** `{ profile: dir }`: resolve to an absolute real path; refuse (`INVALID_INPUT`) when it is, or is inside, a default Chrome or Chromium data directory (`~/Library/Application Support/Google/Chrome`, `~/.config/google-chrome`, `~/.config/chromium` and their Windows and Snap counterparts; list in `defaultProfileDirectories`). Chrome 136 and later silently ignores the debugging switches there, so a pre-check gives a clear error where Chrome gives none. Refuse a directory that is a symbolic link out of its parent.
- [ ] Create the directory with mode 0700 when missing. If it exists, it must be a directory owned by the user; if it holds a Chrome lock (`SingletonLock`), refuse with `INVALID_INPUT` "profile in use".
- [ ] Do not overwrite a dedicated profile's `Default/Preferences`: merge the keys packmein needs into the existing file, or leave it alone when none changed. A test shows an earlier preference survives a second launch.
- [ ] The profile is never removed by packmein. The README says the profile keeps cookies, history and cache after the run, and that the captured logins stay in it.
- [ ] With an endpoint, `{ profile }` stays `UNSUPPORTED_OPTION` (C2b). `{ file }` works there and goes into the new context, but only over `wss:` or a loopback `ws:` URL: cookie values must not cross a network in clear text (C2b).
- [ ] Tests, docs.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A valid file with three cookies for the fixture origins | The server sees exactly those `Cookie` headers on the matching requests, and none on the other origin |
| A file with an `HttpOnly` cookie | Sent; `document.cookie` in the page does not show it |
| A file with a `Secure` cookie, fixture over HTTP on loopback | Chrome treats loopback as trustworthy and may send it; the test records what the server saw and asserts that and not a guess |
| A binary file, an empty file, a 2 MiB file | `INVALID_INPUT` naming size or format, no content |
| A file with a cookie for `com` | Chrome refuses it; the capture goes on; the report's `cookie-skipped` count includes it |
| A missing file or a directory | `INVALID_INPUT` naming the path |
| A cookie value `SECRET-VALUE-123` in a file that is then rejected, and in a failing capture | Appears nowhere in errors, report, or output |
| `{ profile }` pointing at a default Chrome directory (a fake one made in a temporary HOME for the test) | `INVALID_INPUT`, "a dedicated profile is required" |
| `{ profile }` for a new directory | Created with mode 0700; reused by a second capture; logins set in the first are present in the second |
| `{ profile }` for a directory another Chrome has locked | `INVALID_INPUT`, "profile in use" |
| `{ profile }` that is a symbolic link to a default directory | `INVALID_INPUT` |
| `{ profile }` with an endpoint | `UNSUPPORTED_OPTION` |
| `{ file }` with an endpoint | Applied to the capture's context |

## Acceptance criteria

The logging-server test shows the file's cookies sent where Chrome allows and nowhere else. No cookie value appears in any output in the planted-secret test. No path of the user's real Chrome profile is ever opened by a test, by a pre-check that fails first.

## Tests

At least 9 unit cases for the parser and the profile checks (fake HOME in a temporary folder) and at least 4 real-Chrome cases. Planted fault: print the value in a parse error, and show that the secret test fails.

## Verification

```sh
pnpm --filter @packmein/node exec node --test test/cookie-file.test.ts test/profile.test.ts
node --test packages/harness/test/node-cookie-file.test.ts
make ci
```

## Docs to update

`packages/node/README.md` (formats, the privacy of logged-in captures), `docs/guides/` gets no new guide yet, plan 5.3 if the format is fixed there, plan section 9.4.

## Risks and open questions

1. **Cookie file format.** Netscape `cookies.txt` is proposed because the flag is called `--cookie-file`. Supporting Playwright's JSON as well is a second parser. Owner's call.
2. **A real profile: decided (D75).** No. The plan says `profile` is dedicated, and nothing here uses a person's own profile or a copy of it.
3. **Retention.** A dedicated profile on disk keeps logins. Nothing here encrypts it. The README says so, and a logged-in capture is private whatever the file looks like.
4. **Default-directory list.** Written from memory of Chrome's layout as of December 2026; the test builds a fake `HOME` and does not read the real directories. Linux Flatpak, Snap and Windows paths are listed but unmeasured.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

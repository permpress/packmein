# C3: Navigate, wait for load and quiet, and run with page scripts off

> **Decided 2026-12-05 (D73, D83).** D73: the owner chose 'Throw for 400 and above (Recommended)': a status of 400 or more is `NAVIGATION` with the status in the message. D83: the owner chose 'Keep `packmein/<version>` (Recommended)': the route's user-agent token stays `packmein/<version>`, always on, with no caller-set suffix. D84 (2026-12-06): the owner chose 'Match robots on `packmein` (Recommended)', so H1 matches robots on `packmein` and asks for no suffix.

| Field | Value |
|---|---|
| ID | `C3` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.3, 5.4 and 9.4 (row C3) |
| Depends on | C1c |
| ADRs | None |
| Branch | `feat/c3-navigate-and-wait` |
| PR title | `feat(cdp): navigate, wait for load and quiet, and drive scripts-off pages` |
| Size | M (planned 350 lines with tests; waiting policy is where real pages differ from fixtures) |
| PR | — |

## Goal

Open an address in a page of a context and decide when the page is ready to copy. The wait follows the options `timeouts.loadMs`, `settleMs` and `totalMs`, the viewport, and `javascript: false`. With scripts off the host drives the waiting, because page timers never fire. A page that never settles still yields a partial file when it holds a document.

## Context

- Plan section 5.3: `javascript: false` is supported "driving Chrome (experiment E3)"; `timeouts: { totalMs, loadMs, settleMs, scrollMs }`; `viewport` default 1280 by 800. Section 5.4: "A timeout with a usable page gives a partial file"; errors `NAVIGATION` and `TIMEOUT_NO_SNAPSHOT`.
- [E3](../../research/capture-engine/byte-retrieval.md), "With page scripts off": `Emulation.setScriptExecutionDisabled` on every page and frame session before navigation; isolated worlds still read; promises and events fire; `setTimeout` never fired within 3 s; an early script's `DOMContentLoaded` and `load` listeners never fired. Plan section 9.1: "With page scripts off, the host drives waiting, because page timers never fired."
- `packages/harness/src/open-offline.ts`, `watchPage`, and `quiet.ts`, `fallQuiet`: the harness waits for load and then for activity to stop. It throws when a frame attaches late, which real pages do not tolerate (H1's risk note).
- [H1](H1-real-page-runner.md): the route is run with `--timeout 50s` so it can still write before the runner's 60 s limit; "a first start of Chrome has taken 17 s".

## Scope

**In scope:** `openPage`-level `navigate(url, options)` returning `{ finalUrl, status, mimeType }`; the load wait and quiet wait; scripts off; viewport; the user-agent token; timeout and error mapping; a new core loss code `wait-timed-out`.

**Out of scope:** scrolling (C4); copying state (C5a); blocked addresses as an error name (C8d maps the proxy's refusal to `BLOCKED_ADDRESS`); cookies (C7).

## Target files

| File | Change |
|---|---|
| `packages/cdp/src/navigate.ts` | (new) `navigate`, `NavigationResult` |
| `packages/cdp/src/wait.ts` | (new) `waitForLoad`, `waitForQuiet`, deadlines |
| `packages/cdp/src/page-settings.ts` | (new) `applyPageSettings`: scripts off, viewport, user agent |
| `packages/cdp/src/index.ts` | exports |
| `packages/core/src/report.ts`, `losses.ts`, `index.ts` | `wait-timed-out` in `LOSS_CODES` and `LOSS_DROPS_CONTENT` (`true`: content may be missing) |
| `packages/core/test/report.test.ts` | the new code is classified |
| `packages/cdp/test/wait.test.ts` | (new) fake-clock tests of the deadlines |
| `packages/harness/test/cdp-navigate.test.ts` | (new) real Chrome: slow, never-quiet, redirecting and failing pages; scripts off |
| `packages/harness/src/server.ts` | an optional delay and a never-ending response for these tests, if the server lacks them |

## Steps

- [x] `applyPageSettings` runs in the `setup` of C1b for the page and every frame target, before resume: `Emulation.setScriptExecutionDisabled` when `javascript === false`, `Emulation.setDeviceMetricsOverride` from `viewport`, on page targets only (width, height, `deviceScaleFactor: scale ?? 1`, `mobile: false`), and `Emulation.setUserAgentOverride` that keeps Chrome's own string and appends `packmein/<version> (+https://github.com/permpress/packmein)` (plan 5.6: automated capture identifies itself; no impersonation). `HeadlessChrome` stays in the string.
- [x] `navigate`: `Page.navigate`; an `errorText` is `NAVIGATION` with Chrome's text. A navigation that lands on `chrome-error://` is the same. Per context, `Browser.setDownloadBehavior({ behavior: 'deny', browserContextId })`, so that no page or frame writes a file. A top document with a download disposition or a non-HTML `mimeType` is `NAVIGATION` with the type named. HTTP 400 and above: throw `NAVIGATION` with the status in the message (D73).
- [x] `waitForLoad`: `Page.loadEventFired` on the main frame, within `loadMs` (default 30,000, proposal).
- [x] `waitForQuiet`: the request table's `whenQuiet(500)` (proposal), within `settleMs` (default 3,000, proposal). The wait uses only host timers and protocol events, never a timer in the page, so it behaves the same with scripts off.
- [x] Deadlines: every wait ends at the earlier of its own limit and the capture's deadline, which is `totalMs` (default 60,000, proposal) minus a reserve for the copy, the fetches and the pack (proposal: 25%; C13 measures and may change it). Launch time counts toward `totalMs` (H1: 17 s seen).
- [x] Outcomes: loaded and quiet gives `stopReason: 'settled'`. A load or settle limit with a committed document gives `stopReason: 'load-timeout'` or `'settle-timeout'` and the loss `wait-timed-out` (so the file is `partial`, as plan 5.4 says). No committed document by the deadline raises `TIMEOUT_NO_SNAPSHOT`.
- [x] A navigation inside the wait (client redirect, `location` change) restarts the quiet wait but not the load wait, and the final URL is read at the end.
- [x] Tests: fake clock for the deadlines; real Chrome for the rest.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A page whose load event fires after 40 s with `loadMs` 30 s | Partial file path: `stopReason: 'load-timeout'`, loss `wait-timed-out`; the document so far is copied |
| A page that streams a response forever | Same, and `TIMEOUT_NO_SNAPSHOT` only if no document ever committed |
| A page that makes a request every 200 ms for ever | Quiet never comes; ends at `settleMs` with `settle-timeout` and the loss |
| `javascript: false` and a page whose content a `setTimeout` adds | The timer never runs; the file shows the server's HTML; `noscript` content is as Chrome renders it |
| `javascript: false` and a page with a `load` listener on `window` | The listener does not run; `Page.loadEventFired` still ends the wait |
| `javascript: false`, a cross-origin frame | The setting holds in the frame (checked by a script in the frame that writes a marker) |
| DNS failure (`net::ERR_NAME_NOT_RESOLVED`) | `NAVIGATION` with the Chrome text |
| TLS error | `NAVIGATION`; no bypass flag, and no `ignoreCertificateErrors` is ever set |
| HTTP 404 with a body | `NAVIGATION` naming 404 (D73) |
| A URL that downloads a file | `NAVIGATION`, "download, not a page" |
| A URL with a `data:`, `file:`, `javascript:` or `chrome:` scheme | `INVALID_INPUT` before any navigation; only `http:` and `https:` are accepted |
| A redirect chain through two hosts | `finalUrl` is the last; the chain stays in the request table |
| `totalMs` smaller than `loadMs` | The wait ends at `totalMs`; there is no error for the setting |
| Viewport `{ width: 800, height: 600 }` | `window.innerWidth` is 800 in the top page (a frame's width is its element's) |
| The user agent | Contains Chrome's own string and the `packmein/` token, and `navigator.userAgent` in the page agrees |

## Acceptance criteria

Real-Chrome tests prove each row. A page that never settles and a page that never loads both end by their deadline with the stated result. The scripts-off tests show a timer-built page unchanged by waiting. The default numbers are named constants with a comment that they are proposals.

## Tests

`packages/cdp/test/wait.test.ts`: at least 8 deadline cases with a fake clock. `packages/harness/test/cdp-navigate.test.ts`: at least 9 cases above (the harness server gains a slow route and an endless route). Planted fault: let the quiet wait use `setTimeout` inside the page, and show that the scripts-off test fails.

## Verification

```sh
pnpm --filter @packmein/cdp exec node --test test/wait.test.ts
node --test packages/harness/test/cdp-navigate.test.ts
make ci
```

## Docs to update

`packages/cdp/README.md` (the defaults and why), `packages/core/README.md` (the new loss code), plan section 9.4. No changeset (D23).

## Risks and open questions

1. **HTTP error statuses: decided (D73).** Plan 5.4 names `NAVIGATION` only for navigation failures. A 404 page is a real page and a user may want it; [H1](H1-real-page-runner.md) treats 401, 403 and 429 as `blocked` and wants no retry. The owner chose to throw `NAVIGATION` for status 400 and above and let the caller decide, with the status in the message.
2. **The user-agent token: decided (D83).** The token is `packmein/<version>`, always on, with no switch and no caller-set suffix (that would be a new option in plan 5.3 and flag in 5.5). H1 matches robots on `packmein` (D84), so it needs no token of its own and C3 allows no caller suffix.
3. **Defaults.** 30 s, 3 s, 500 ms, 25% and 60 s are ours. Plan section 7.2 sets only "capture within 60 s". C13 measures real pages.
4. **`wait-timed-out` classification.** Marked as dropping content, so a timed-out file is `partial`. That follows plan 5.4. It is the first code that a route (not the packer or the walker) adds, so the table in `losses.ts` changes.
5. **Pages that need scripts to be readable at all.** With `javascript: false` a single-page app shows an empty shell. That is the option working. The report's `losses` do not say so; whether they should is open for the owner.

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

- `packages/cdp/src/navigate.ts`: `navigate(tab, url, options)` and `denyDownloads`. It accepts only `http:` and `https:` addresses, denies downloads for the context, enables page and lifecycle events, sends `Page.navigate`, checks the document's request, waits, and reads the final address from the navigation history. The result is `{ finalUrl, status, mimeType, stopReason, losses }`. The todo named three fields; `stopReason` and `losses` are added because the outcomes step needs them.
- `packages/cdp/src/wait.ts`: the defaults as named constants (30 s, 3 s, 500 ms, 25%, 60 s, all marked as proposals), `resolveTimeouts`, `waitDeadline` and `waitForPage`, which takes a clock so the deadlines are tested without waiting.
- `packages/cdp/src/page-settings.ts`: `resolvePageSettings` (checks the options, reads Chrome's user agent once) and `applyPageSettings` (scripts off and user agent on a page and each frame, the viewport on the page only).
- Core: the loss code `wait-timed-out`, listed as content-dropping in `LOSS_DROPS_CONTENT`.
- Tests: 13 fake-clock cases in `wait.test.ts` and 10 in `page-settings.test.ts` (`packages/cdp/test`); 17 real-Chrome cases in `packages/harness/test/cdp-navigate.test.ts`. The harness site (`request-site.ts`) gained a delay, a never-answering route and a user-agent log.
- Planted fault, run once: the quiet wait made to evaluate `setTimeout` in the page. The scripts-off test failed (the wait ended in `settle-timeout`), as required. The fault was removed.

### Deviations and notes

- The todo says the harness server gains the slow and endless routes; they went into `packages/harness/test/request-site.ts`, which the request-table tests already use.
- The load wait reads the `load` lifecycle event of the committed document, not `Page.loadEventFired`. The latter names no document, so the load of the empty page that was open first could end the wait. Scripts off still fire it (a test shows this).
- `loadMs` counts from the start of the navigation. `totalMs` counts from `startedAt`, so Chrome's launch counts toward it. `TIMEOUT_NO_SNAPSHOT` fires at the load limit or the deadline, whichever is first.
- The document on show is found by loader id: Chrome gives a navigation request the id of its loader. A document that answered and then broke off stays a partial page.
- A worker gets the user-agent token through `Network.setUserAgentOverride`. A popup, a shared worker and a service worker get none (D88).
- Validation I added: a viewport side of 1 to 16,384, a scale above 0 and at most 8, `javascript` must be a boolean, the version must be plain text, `startedAt` must be an earlier `performance.now()` reading.
- A DNS failure in the sealed Chrome shows the proxy's failure text, not `ERR_NAME_NOT_RESOLVED`; the mapping is the same.
- `knip.json` ignores the `openssl` binary, which the TLS test uses to make a throwaway certificate.
- With scripts off, `noscript` content shows (`'|staticns'` in the test). With scripts on, it also appears in the text.
- No changeset (D23).

### Reviews

- Opus first round, three small reviews (the waits; navigate, settings and core; the tests). Fixed: the earlier-document load ending the wait, the document found by loader id, `loadMs` from the navigation, option validation, a worker's user agent, setup commands obeying abort and deadline, a restart test that did not prove the restart, a launch-time margin that would flake, a download check with a fixed wait, hung tests that now fail fast, and leak and abort cases.
- Readability: a read of the diff against the skill. Fixed in its own commit (names, one return vocabulary, the version check). Left alone with reasons in the commit message.
- Opus second round, independent. Fixed: the shared setup budget, `Page.stopLoading` on a timeout, a cap on remembered loaders, the fallback for a document with no request, the restart test margins, a noscript case, and documentation of `finalUrl`, the popup limit and the lifecycle event.
- Prose: drafted with the writing guidelines; `writing-review` was a self-review, not an independent one.

### Open

- A prerendered page that becomes the shown document gets scripts off and the user agent (it is a `frame` target) but not the viewport.
- The final address and the document's status are read in two steps; a commit between them could pair them wrongly. Not seen in tests.
- No unit test drives `watchPage` on the fake connection, so the event orders it handles (a `load` before `frameNavigated`, a late load from the first page) are covered by real Chrome only.
- The defaults (30 s, 3 s, 500 ms, 25%, 60 s) are ours; C13 measures them.
- Whether the report should say that a scripts-off single-page app shows an empty shell (risk 5 of the todo) is still the owner's.
- `make ci`: see the pull request for the result of the full run with Bun.

### Later decisions (2026-12-06)

- D111: 'Yes, add a note (Recommended)'. [C3a](../ready/C3a-scripts-off-empty-shell-note.md) reports a scripts-off page that shows an empty shell. This answers risk 5.
- D112: 'Acceptable (Recommended)'. A popup, a shared worker and a service worker get no user-agent token (D88), which still meets plan 5.6's rule that the route identifies itself.
- D113: 'Fold into C5b (Recommended)'. The viewport of a prerendered page that becomes the shown document is a step of [C5b](../ongoing/C5b-cdp-frames.md).
- D114: 'Leave it to B17 (Recommended)'. `finalUrl` stays as Chrome reports it; [B17](../ready/B17-source-address-cleaning.md) cleans it where the report is built.
- D115: 'Yes, keep as proposals (Recommended)'. The defaults of 30 s, 3 s, 500 ms, 25% and 60 s stay proposals until C13 measures them.
- D116: 'Only if it shows again (Recommended)'. The `open-live` test timeout seen once has no todo.

# C5a: Capture the top frame through the injected bundle in an isolated world

| Field | Value |
|---|---|
| ID | `C5a` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 6, 7.1 and 9.4 (row C5a) |
| Depends on | B10, C3 |
| ADRs | None |
| Branch | `feat/c5a-snapshot-handoff` |
| PR title | `feat(cdp): copy a page's top frame through the injected bundle` |
| Size | M (planned 350 lines with tests; B10's hand-off to the host is the unknown) |
| PR | — |

## Goal

The first end-to-end Chrome capture. The driver registers B10's install script in an isolated world and navigates (C3). It evaluates the run script in that world and reads the walk result in bounded slices. It feeds the records to `pack` with the browser's parser as the verifier. The `text` fixture scores the same as its hand-written `saved.html`, as in B10's page test, but now through a CDP connection that is not the harness's.

## Context

- [B10](../done/B10-page-walker-and-bundle.md): the walker, `INSTALL_SCRIPT` and `INJECTED_SCRIPT`, the `getters` report field (`isolated` on this route), the frozen hook object under a random property name, and `Injected.walk(optionsJson)` and `run(optionsJson)`. Its end-to-end test already evaluates in an isolated world with `earlyScripts` and `world`, which this todo does with the product client.
- [Clean getters (E10)](../../research/capture-engine/clean-getters.md): "Where CDP drives the page (the Chrome route), run the walk in an isolated world (`Page.createIsolatedWorld`), still with the saved getters." Decision D22.
- Plan section 5.1: the Node route flow. `packages/core/src/pack.ts`: `pack(items, { verify, sink, route, version, losses, url, finalUrl, options, getters, flags })`.
- `packages/browser/src/parse-tree.ts`: `parseTree` is "one self-contained function, so Chrome can run its source" (`docs/agents/layout.md`); `verifyWith(parse)` takes a parse function that may run elsewhere. This todo supplies the one that runs in the capture's own Chrome, for skeletons that fit one message; C10 makes it handle large ones.
- [E8](../../research/capture-engine/skeleton-verification.md): one message of 100 MiB or more hung the driver, so this todo refuses a skeleton over a stated size until C10.

## Scope

**In scope:** `captureTopFrame(page, options)` returning a record stream and the walk's `losses`, `getters` and `flags`; the install registration with a random world name and hook name; finding the world's context (`Runtime.executionContextCreated`); reading the walk result in slices; a Chrome-backed `Verifier` that runs in a separate `about:blank` page of its own context with scripts off, never in the captured page (a hostile page must not judge its own output; the harness's verifier does the same); the first end-to-end test, on the `text` fixture.

**Out of scope:** child frames (C5b) and closed shadow roots (C5c); resource bytes (C6a, C6b; until then the stream holds no resource items and a page with images is `partial` with `resource-unreadable` as the packer reports); cookies; scroll (C4 is wired in C9b); the options check and file output (C9a, C9b).

## Target files

| File | Change |
|---|---|
| `packages/cdp/package.json` | add `@packmein/core` and `@packmein/browser` as `workspace:*` (the direction check lists both) |
| `packages/cdp/src/driver.ts` | (new) `captureTopFrame`, the hook-name and world-name generation |
| `packages/cdp/src/walk-read.ts` | (new) `readWalk`: the sliced read of the result |
| `packages/cdp/src/verifier.ts` | (new) `chromeVerifier(session)`: `verifyWith(parse)` where `parse` runs `parseTree` in Chrome |
| `packages/cdp/src/index.ts` | exports |
| `packages/harness/test/cdp-capture-text.test.ts` | (new) the first end-to-end test |

## Steps

- [x] Generate a random 16-byte hex name for the world and one for the hook property, per capture, from `crypto.getRandomValues`. B10's design prepends the mode and the property name to `INSTALL_SCRIPT`; this driver does that with mode `'isolated-world'`.
- [x] Per page target (C1b `setup`), call `Page.addScriptToEvaluateOnNewDocument({ source, worldName, runImmediately: true })` before navigation. Find the world's context through `Runtime.executionContextCreated` where `auxData.frameId` is the main frame and `name` is the world name; fall back to `Page.createIsolatedWorld` for a document that was already loaded (an endpoint Chrome may hand over a loaded page).
- [x] After C3's wait, evaluate `INJECTED_SCRIPT` in that context. Check that the hook is present and frozen before calling `walk`; if not, raise `CdpError('hook-missing')`, which C9b maps to a failure with a stated reason (see the risks).
- [x] Read the result. Proposal: keep `walk`'s return value in the isolated world under a third random name; read its JSON in slices of at most 4 MiB through `Runtime.callFunctionOn` (E8 found chunks of 4 to 16 MiB cheap; one message of 100 MiB hung). B10's `walk` returns the whole result in one value; if it cannot be held that way for a 100,000-node page with 1 MiB text nodes, the slice reader is needed. Record the largest result measured.
- [x] Turn the result into the item stream B8 documents: the walker's records, in order, as an `AsyncIterable`. The driver does not judge or alter them.
- [x] Call `pack` with `route: 'chrome'`, `getters` and `flags` from the walk, `url` and `finalUrl` from C3, and the Chrome verifier. Chrome-backed verifier: `parseTree`'s source is sent with the text in one `Runtime.evaluate` (skeletons are small: tokens stand in for resource bytes). A skeleton over 32 MiB (proposal, a third of the limit that hung) is refused with `INVALID_INPUT` until C10.
- [x] Release the world, the page and the context when `pack` ends, also on failure and on abort.
- [x] Test the first fixture, then the hostile ones below.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| The `text` fixture | `checkOffline` finds nothing; every harness score equals `saved.html`'s; report `status: 'complete'`, `route: 'chrome'`, `getters: 'isolated'`, `losses` as `routes.chrome.losses` says |
| A page script that replaces `Node.prototype.firstChild` and `Reflect.apply` before the walk | The records equal the tree read by `DOM.getDocument` (E10's corpus, at least five attack kinds) |
| A page that defines `window[<guess of the hook name>]` | The page world cannot see the isolated world's hook; the walk is unchanged |
| A second evaluation of `INJECTED_SCRIPT` in the same world | Works; the same hook is found |
| The page navigates away between the wait and the walk | The walk fails with a named error; no records from a different document are mixed in |
| A walk result larger than 4 MiB | Arrives whole through slices; byte-equal to what the page held |
| A skeleton over 32 MiB | `INVALID_INPUT` naming the limit and C10 |
| The page crashes during the walk | `NAVIGATION`-class failure with a stated reason, not a hang (the capture's deadline ends it) |
| The signal aborts during the walk | `ABORTED`; the context is disposed |
| `INSTALL_SCRIPT` never ran (CSP, a crashed frame) | `hook-missing` error; no walk |

## Acceptance criteria

The `text` fixture passes the offline check and equals `saved.html` on every measure, from a capture through `@packmein/cdp` over the harness adapter. E10's attack pages read the true tree. No `walk` call happens in the page's own world. The world and hook names differ between two captures.

## Tests

`packages/harness/test/cdp-capture-text.test.ts`: at least 8 cases (the rows above). Unit tests for `readWalk` on the fake connection (at least 4). Planted fault: evaluate the run script in the page's world instead, and show that the attack-page test fails.

## Verification

```sh
node --test packages/harness/test/cdp-capture-text.test.ts
make ci
```

## Docs to update

`packages/cdp/README.md`, `docs/agents/layout.md`, plan section 9.4.

## Risks and open questions

- **B10's hand-off shape.** B10 returns `walk` and `run` results by value and splits output into 8 MiB base64 chunks for `run`. If the todo that lands differs, this todo adapts; the slice reader and the hook check are ours.
- **`hook-missing` has no error code.** Plan 5.4 names no code for "the page's own policy stopped the install". Proposed: a failure code is added in C9b if the owner wants it named; until then it is a plain failure with the reason. Needs the owner.
- **Late frames and `srcdoc`.** The early script covers frames the page creates after it ran. Frames the hook does not cover (E10: `srcdoc`, `document.write`, popups) stay a limit; C5b reports them.
- **A page-world early hook for closed shadow roots.** B10 says the shadow todo "adds a page-world hook … which must run before page code". C5c registers it; this todo does not.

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

- `packages/cdp/src/driver.ts`: `prepareTopFrame` registers the install script with `Page.addScriptToEvaluateOnNewDocument`, a random world name and `runImmediately`, before the navigation. `walkTopFrame` walks the document on show and reads the result back. `captureTopFrame` runs both around C3's `navigate` and returns the records as an `AsyncIterable`, with the waits' and the walk's losses, `getters` and `flags`. `packTopFrame` adds `pack` on the route `chrome` with the Chrome verifier and releases what it made on success, failure and abort.
- `packages/cdp/src/world.ts`, `walk-read.ts`: three random names per capture (world, hook, holder), the install and walk expressions, and `readText` and `readJson`, which keep the walk's text in the world and read it back in slices of at most 4 MiB characters, never cutting a surrogate pair. the limit of 128 Mi characters refuses a larger result before any slice is read.
- `packages/cdp/src/verifier.ts`: `chromeVerifier(client)` returns `{ verify, close }`. It opens an empty page in a context of its own with page scripts off, and runs `parseTree` there. A skeleton whose message is over 32 MiB (UTF-8, counted after the text is escaped twice) is `INVALID_INPUT`.
- `NavigationResult` gained `loaderId`; `CdpErrorKind` gained `hook-missing`. `@packmein/cdp` now depends on `@packmein/browser` (the direction check already allowed it).
- Tests: 12 on `readText` and `readJson`, 23 on the driver, and 6 on the verifier, all on a `node:vm` session or the fake connection (`packages/cdp/test`); 13 in real Chrome (`packages/harness/test/cdp-capture-text.test.ts`). The harness's `openTab`, `closeTab` and the `text` scoring moved to `cdp-helpers.ts` and `text-scores.ts` so that the new test and the old ones share them.
- Planted fault, run once: the install script registered in the page's world and the walk evaluated there. The attack test failed, because a page that replaced `Object.getOwnPropertyDescriptor` broke even the hook check. The fault was removed.
- Largest result measured: 68.5 million characters (45,000 small elements and sixty texts of one million characters), 92 records, read and parsed in about 7 seconds on a heavily loaded laptop. The 100,000-node default with 1 MiB texts could reach more; the 128 Mi limit is a proposal.

### Deviations and notes

- **No `executionContextCreated`.** Step 2 asked the driver to follow `Runtime.executionContextCreated`. `Runtime.enable` makes Chrome send the page's console and error events, which carry strings of the page's choosing, and one over `maxMessageChars` would fail the shared client. After the wait the driver calls `Page.createIsolatedWorld` with the same world name instead, which Chrome answers with the world that the early script made. The `installNow` option runs the install script in that world for a document that was loaded first. It is tested on a fake session only, because `captureTopFrame` always navigates.
- **The hook check is in the walk's own expression**, not a separate command, so that a context number reused by another process cannot run the walk in the page's world (the bundle would then fall back to the page's getters). An answer whose `getters` is not `isolated` is refused too.
- **The document is identified by its loader id**, which `navigate` now reports, not by its address: a reload of the same address is refused, and a `pushState` is not.
- **`captureTopFrame(tab, url, options)`** takes the tab that C3 uses, and `packTopFrame` takes a sink and a version. The todo's `captureTopFrame(page, options)` did not say where the address came from. `chromeVerifier` takes the client, not a session, because it makes its own context and page.
- **The context and the target tree stay the caller's.** `packTopFrame` releases the early script, the held text and the verifier's context; the tab's context, page and tree are disposed by whoever made them (C9b), because they hold the settings and the watch.
- **`hook-missing` is a `CdpError` kind**, with no public error code, as the todo proposed.
- **The error for a skeleton over the limit** names the limit and says larger output needs a later step; it names no todo, because source and messages carry no todo IDs. `pack` wraps a verifier error in `UNSAFE_OUTPUT`, so `packTopFrame` rethrows the inner `INVALID_INPUT`.
- **The deadline** is `startedAt` plus `totalMs`: past it, the copy ends with `TIMEOUT_NO_SNAPSHOT`. `pack` and the verifier run without it.
- With page scripts off, Chrome 158 still runs the early script in its isolated world, and the `text` fixture is copied.
- The real-Chrome tests use `withCdpClient`, the product client over the harness's sealed Chrome, not `openLimitedSession`, which wraps the harness's own `DevTools` session. Each step carries its own limit through `withinLimit`. The scoring runs after the capture's Chrome has closed.
- No changeset (D23). B10d is not merged, so the driver uses `walk`, not `run`; the slice reader is ours.

### Reviews

- Opus first round, one on the source and one on the tests. Source: a numeric context id could send the walk into the page's world, the size limit counted the text and not the message, nothing bounded the result, the capture's deadline stopped at the wait, a crash was seen only after `Inspector.enable`, an abort could leave the early script behind, a refusal by the walk lost its code, and closing the verifier could replace the result (all fixed). Tests: the abort and crash cases were not deterministic or not in Chrome, the fake ignored the context id and `returnByValue`, the hook check was always rewritten, scoring ran inside the capture's time limit, and the `after` hook could leave a server open (all fixed).
- Opus second round, independent: the README described a design that was not built, a reload of the same address passed the one-document check, the limit counted characters and not bytes, the walk's command timeout ignored the deadline, and every error reply became "document gone" (all fixed).
- Readability: a fresh subagent, ten findings, in its own commit (generic reader wording, the hook mark, the world call's name, shared helpers, test markers, names and comments). Left alone, with reasons in the commit message.
- Prose: drafted with the writing guidelines; `writing-review` was a self-review, not an independent one.

### Open

- A `pushState` or a reload that completes the same document is not seen; a document that changes after the walk's last read is caught only by a lost context.
- `pack` and the verifier have no deadline of their own (C9b may add one). A registration that times out at 10 s can leave its script on the caller's tab; it is isolated and frozen.
- The abort test aborts before the keep command, so it shows the early script's removal, not an abort inside the verifier (D134 adds that test to C9b).
- The public name of `hook-missing` (the owner's, as plan section 9.4 says).
- The 128 Mi characters of a read and the 32 MiB message limit are proposals; C10 and C13 measure them.
- `make ci`: GitHub's code job passed on `122a654` (15m9s). Locally, Node passed 1602 tests and Bun had 3 timeouts under load (the core spool tests of B8b, D135).

### Later decisions (2026-12-06)

- D129: 'Keep as internal kind (Recommended)'. `hook-missing` stays a `CdpErrorKind` with no public error code.
- D130: 'Yes, share it in C9b (Recommended)'. [C9b](../ready/C9b-node-capture.md) gives `pack` and the verifier the capture's deadline.
- D131: 'Keep until C10/C13 (Recommended)'. The limits of 128 Mi characters and 32 MiB stay proposals.
- D132: 'Yes, tolerated (Recommended)'. A `pushState` that completes the same document is not seen.
- D133: 'Fold into C9b/C2c review (Recommended)'. The registration timeout that leaves an early script is reviewed in C9b and [C2c](../ready/C2c-node-launcher-follow-ups.md).
- D134: 'Add to C9b's tests (Recommended)'. The abort test inside the verifier belongs to C9b.
- D135: 'Yes, small todo (Recommended)'. [B8b](B8b-longer-timeout-for-slow-core-spool-tests.md) lengthens the timeout of the slow core spool tests; the 3 Bun timeouts above are these tests.
- Answered 2026-12-07 (D173): `packTopFrame` does not pass the byte fetcher to `pack`, so the Chrome route reports `resource-unreadable` for images. [C6c](../ready/C6c-wire-byte-fetcher-into-chrome-capture.md) wires it.

# C1b: Attach to every frame and worker target, and make isolated contexts

| Field | Value |
|---|---|
| ID | `C1b` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 7.1 and 9.4 (row C1b) |
| Depends on | C1a |
| ADRs | [0004](../../decisions/0004-split-packages-under-packmein-scope.md) |
| Branch | `feat/c1b-cdp-targets` |
| PR title | `feat(cdp): attach to every frame and worker and create isolated contexts` |
| Size | M (planned 300 lines with tests; the attach logic is the part earlier work found subtle) |
| PR | — |

## Goal

On top of the C1a client, track every target of a capture: the page, each frame that Chrome moves into its own process (a cross-origin frame), and workers. Each one is attached on a flat session before it runs a line of its own code, and a new browser context holds the whole capture. The first real-Chrome tests of the package run here.

## Context

- Plan section 5.1: "Find or connect to Chrome, new isolated context, attach to every frame". Section 7.1: "It must see requests from every frame. Attaching to each frame target missed loads in E1; disabling sandboxed-frame isolation showed them."
- [E3](../../research/capture-engine/byte-retrieval.md), recommendation 1: "Attach every target before it runs." On its local site Chrome gave four frames their own sessions, including nested and sandboxed ones. `Fetch.enable` is missing on worker sessions, and `Network.loadNetworkResource` answers "Target not supported" on a dedicated worker's session.
- `packages/harness/src/chrome.ts` turns `IsolateSandboxedIframes` off so one session sees sandboxed frames. A capture that must read those frames cannot rely on that: it needs the sessions. The todo records which way it goes (see the risks).
- `packages/harness/fixtures/frames/`: the page, a middle frame on the second origin and an inner frame back on the first.

## Scope

**In scope:** `Target.setAutoAttach` with `flatten: true`, `waitForDebuggerOnStart: true` and `filter` for page, iframe and worker types; a `TargetTree` that follows `attachedToTarget`, `detachedFromTarget` and `targetInfoChanged`; `runIfWaitingForDebugger` after the caller's setup callback; `createContext()` through `Target.createBrowserContext`; `openPage(context)`. Real-Chrome tests in the harness.

**Out of scope:** what the caller enables on each session (C1c, C3); request bodies (C6a); service worker and shared worker handling beyond "attached and resumed".

## Target files

| File | Change |
|---|---|
| `packages/cdp/src/targets.ts` | (new) `TargetTree`, `Target`, `onTarget(setup)` |
| `packages/cdp/src/context.ts` | (new) `createContext`, `openPage`, disposal |
| `packages/cdp/src/index.ts` | exports |
| `packages/cdp/test/targets.test.ts` | (new) fake-connection tests of the event handling |
| `packages/harness/test/cdp-targets.test.ts` | (new) real Chrome: fixture `frames`, a worker page, a sandboxed frame |
| `packages/harness/test/cdp-helpers.ts` | (new) adapts the harness's sealed Chrome to `CdpConnection`, for tests only |
| `packages/harness/package.json` | `@packmein/cdp` as a dependency, so that knip sees the use |

## Steps

- [x] Write the harness adapter first (`cdp-helpers.ts`): the sealed Chrome of `withIsolatedChrome` speaks over pipes; wrap its `DevTools` as a `CdpConnection`. Keep it test-only.
- [x] `createContext()`: `Target.createBrowserContext({ disposeOnDetach: true })`; `openPage(context)`: `Target.createTarget({ url: 'about:blank', browserContextId })`, then `Target.attachToTarget({ flatten: true })`. Disposal calls `Target.disposeBrowserContext` and does not throw when Chrome is already gone.
- [x] `TargetTree` calls `Target.setAutoAttach` on the capture's own page session, and on every frame and worker session attached below it, with `flatten: true` and `waitForDebuggerOnStart: true`. It never calls it on the browser session: that would pause and attach to new targets of every context, including a user's own tabs on a supplied endpoint. For each `attachedToTarget` it runs the caller's `setup(target)` and only then `Runtime.runIfWaitingForDebugger`. A setup that throws closes the capture with that error; the target is not resumed.
- [x] Keep a tree: target id, type, parent, session id, url. A frame that stays in the page's process has no target of its own; the tree reads it from `Page.frameAttached` and `Page.frameNavigated` on its parent session, and C3 uses that. Say which is which in the type.
- [x] Remove a target on `detachedFromTarget`; mark a crash from `Inspector.targetCrashed` on its session (no target discovery is switched on); reject commands to a session that is gone with `CdpError('detached')` instead of waiting for a timeout.
- [x] Tests on the fake connection: attach order, setup before resume, a throwing setup, detach during a command.
- [x] Real-Chrome tests: the `frames` fixture gives three documents, with the middle one as its own target; a page with a dedicated worker attaches the worker; a `sandbox` iframe attaches; the context's cookies are gone after disposal.
- [x] Document in the README which Chrome flags the tests rely on, and record in the pull request whether `IsolateSandboxedIframes` stays off in the product (see the risks).

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A cross-origin frame inside a cross-origin frame (A in B in A) | Each gets its own session; the tree holds the chain |
| A frame removed while setup runs | `detached` error to its pending commands; the capture goes on |
| `setup` takes longer than the caller's timeout | The caller's signal aborts; the target is left paused until the context is disposed (never resumed) |
| A dedicated worker | Attached; `Fetch.enable` is not sent to it; the tree marks it `worker` |
| A service worker or shared worker target | Seen and resumed; not part of the capture (listed in the tree with type) |
| Two captures at once in two contexts | Targets and events do not mix, because each tree attaches below its own page only |
| Chrome crashes a frame process | `Inspector.targetCrashed` marks the target; commands to it reject; the report can name it (C5b) |
| `disposeBrowserContext` fails because Chrome left | Disposal resolves; no second error hides the first |
| A popup the page opens with `window.open` | Not part of the capture; the tree notes it and the policy in C8d still applies to it |

## Acceptance criteria

In real Chrome, the `frames` fixture shows three targets with the right parent chain. Each is set up before its first script runs: a script planted in the inner frame reads a flag that `setup` set through `Page.addScriptToEvaluateOnNewDocument`. The context's storage is empty after disposal. All targets are gone when the sealed Chrome closes.

## Tests

`packages/cdp/test/targets.test.ts` (fake connection, at least 8 cases) and `packages/harness/test/cdp-targets.test.ts` (`BROWSER_TEST` options from `offline-helpers.ts`, at least 5 cases). Planted fault: resume before `setup` finishes, and show that the flag test fails.

## Verification

```sh
pnpm --filter @packmein/cdp exec node --test test/targets.test.ts
node --test packages/harness/test/cdp-targets.test.ts
make ci
```

## Docs to update

`packages/cdp/README.md`, `docs/agents/layout.md`, plan section 9.4.

## Risks and open questions

- **`IsolateSandboxedIframes`.** The harness turns it off so that one session sees a sandboxed frame's requests. The route can keep it on and attach to the sandboxed frame instead, which E3 did for "Sandboxed frame image". Proposed: keep it on in the product and rely on sessions. Not decided until the test here shows both reach the same bytes.
- **Chrome's attach filter.** The `filter` parameter's exact syntax changes between versions. The test reads the version it ran on and records it.
- **Frames that share the page's process.** They have no target. C5b must read them through the parent's session and their own execution contexts, not through a target.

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

- `packages/cdp/src/context.ts`: `createContext` (`Target.createBrowserContext` with `disposeOnDetach`), `openPage` (a page in that context on a flat session; it closes the target if the attach fails) and `dispose`, which is idempotent, retryable after a failure, and resolves when the client has already ended.
- `packages/cdp/src/targets.ts`: `TargetTree.start(client, page, { onTarget })`. It calls `Target.setAutoAttach` (`flatten`, `waitForDebuggerOnStart`, a type filter) on the capture's page session and on each frame and dedicated worker below it, never on the browser session. For each one it runs auto-attach, `Inspector.enable` (frames only), the caller's `onTarget`, and then `Runtime.runIfWaitingForDebugger`. `targets()` lists targets with their own session; `localFrames()` lists frames that share a process, from `Page.frameAttached` and `Page.frameNavigated`. A setup that throws aborts `tree.failed`, makes `settled()` reject and leaves every target that has not been resumed paused. A detached or crashed session rejects commands at once with `CdpError('detached')`. When the connection ends every target is marked gone. The tree holds at most 1,000 targets and as many local frames.
- `CdpErrorKind` gained `detached`. The harness gained `isolateSandboxedIframes` on `withIsolatedChrome` and `test/cdp-helpers.ts`, which wraps the sealed Chrome as a `CdpConnection`.
- Tests: 27 cases on the fake connection (`packages/cdp/test/targets.test.ts`, also on Bun) and 12 in real Chrome 158 (`packages/harness/test/cdp-targets.test.ts`): the `frames` fixture chain, a flag planted by `setup` that a script in the innermost frame reads, a dedicated worker, a sandboxed frame with isolation on and off, a crash, cookies gone after disposal, two captures that do not mix, and targets gone when Chrome closes.
- Planted fault: resuming the target before `onTarget` finishes makes the flag test fail (run twice, with the setup slowed by 300 ms so that the result does not depend on timing).

### Findings about Chrome 158

- Chrome attaches frames and dedicated workers through a page's auto-attach. It did not attach a popup (`window.open`) or a shared worker, and neither waits for a debugger. Service workers attach only from the browser session, which this tree never uses. So the tree lists none of these, and the todo's rows for a popup and for service and shared workers are met only in the sense that nothing of them pauses. The kinds `popup` and `other` stay for what a future Chrome attaches; a test fails when Chrome starts to attach a popup or shared worker. C8d needs another way to see popups.
- `Inspector.enable` is not available on a worker's session, and `Inspector.targetCrashed` reaches a frame only after it, so the tree enables it on frames.
- `IsolateSandboxedIframes` (the todo's open question): a request of a sandboxed frame is seen in both settings. With isolation off it arrives on the page's session; with it on, on the frame's own session, and the frame is a target. The test compares the request's address and the session, not response bytes, because `Fetch` and byte reads belong to C1c and C6a. Proposed, not decided: keep it on in the product and rely on sessions, which needs the same setup for every frame. The owner decides.
- On Linux in CI, `Page.crash` on a frame's session neither set `crashed` nor ended the session within 20 s, though it works on macOS. The real-Chrome crash test therefore runs on macOS only; the fake-connection tests cover the crash handling everywhere. Why Linux differs was not examined, so a crash in a Linux Chrome may not reach the tree. Decided 2026-12-06 (D90, 'Yes, a research todo (Recommended)'): [E13](../ready/E13-page-crash-on-linux.md) examines it.
- The Chrome version of each run is written as a test diagnostic.

### Deviations and notes

- The harness's `chrome.ts` is not in the todo's file list. It gained one option (`isolateSandboxedIframes`, default off, so every earlier test is unchanged) because the sandboxed-frame test needs Chrome's own isolation.
- The todo says that a throwing setup "closes the capture". The tree does not close the client or the context, which the caller owns: it aborts `tree.failed`, rejects `settled()` and leaves targets paused.
- `onTarget` gets no signal. A setup that outlasts the caller's time limit is the caller's to abandon; the target stays paused until the context is disposed. A prerendered page (`subtype: 'prerender'`) is set up like a frame because it can become the capture's document.
- The real-Chrome tests do not use `@packmein/node`'s launcher: the harness's sealed Chrome (proxy that refuses everything but the fixture servers) is the todo's way, and the launcher has no proxy.
- `createContext` aborted while Chrome makes the context returns nothing to dispose; Chrome removes the context when the connection ends.
- No changeset (D23); the package is private.

### Reviews

- Opus first round, four small reviews: children of a detached target and the capture page were never marked gone, a repeated attach was not guarded, targets in flight resumed after a failure, a crash was never seen without `Inspector.enable`, targets were not marked gone with the connection, `maxTargets` was unchecked, `openPage` leaked a page when the attach failed, and the real-Chrome tests proved less than their names (flag marker, cookie probe, two contexts, worker resumed). All fixed.
- Opus second round, two independent reviews: a prerendered page, a frame that swaps back into its parent's process, `stop()` and the setup limit (documented), test claims that overreached (renamed), and cases added. `waitingForDebugger: false` is not recorded on `Target`, and a connection that ends marks targets gone but keeps them listed; both are open.
- Readability: a fresh subagent with the skill read the diff cold; its findings are in their own commit.
- Prose: drafted with the writing guidelines; the `writing-review` pass was a self-review.

### Open

- Owner: keep `IsolateSandboxedIframes` on in the product (above)? Decided 2026-12-06 (D87, 'Keep it on (Recommended)'): it stays on, and the product relies on sessions.
- How C8d sees popups, since Chrome 158 does not attach them through the page. Decided 2026-12-06 (D88, 'Proxy covers it, tree ignores them (Recommended)'): the proxy of D35 refuses private addresses whatever opens the connection, and the tree ignores popups and shared workers. A test in C8d fails if Chrome starts to attach them.
- Whether `Target` should carry `waitingForDebugger` so that C5b can report a target that was set up late. Decided 2026-12-06 (D89, 'Yes, add it (Recommended)'): C5b adds it.
- `make ci` green on the first queued run, 2026-12-06: script tests 57 pass; Node 1,328 pass, 0 fail; Bun 901 pass, 427 skipped (the Chrome files run on Node only), 0 fail.

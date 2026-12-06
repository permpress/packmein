# C1b: Attach to every frame and worker target, and make isolated contexts

| Field | Value |
|---|---|
| ID | `C1b` |
| Status | `ongoing` |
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

- [ ] Write the harness adapter first (`cdp-helpers.ts`): the sealed Chrome of `withIsolatedChrome` speaks over pipes; wrap its `DevTools` as a `CdpConnection`. Keep it test-only.
- [ ] `createContext()`: `Target.createBrowserContext({ disposeOnDetach: true })`; `openPage(context)`: `Target.createTarget({ url: 'about:blank', browserContextId })`, then `Target.attachToTarget({ flatten: true })`. Disposal calls `Target.disposeBrowserContext` and does not throw when Chrome is already gone.
- [ ] `TargetTree` calls `Target.setAutoAttach` on the capture's own page session, and on every frame and worker session attached below it, with `flatten: true` and `waitForDebuggerOnStart: true`. It never calls it on the browser session: that would pause and attach to new targets of every context, including a user's own tabs on a supplied endpoint. For each `attachedToTarget` it runs the caller's `setup(target)` and only then `Runtime.runIfWaitingForDebugger`. A setup that throws closes the capture with that error; the target is not resumed.
- [ ] Keep a tree: target id, type, parent, session id, url. A frame that stays in the page's process has no target of its own; the tree reads it from `Page.frameAttached` and `Page.frameNavigated` on its parent session, and C3 uses that. Say which is which in the type.
- [ ] Remove a target on `detachedFromTarget`; mark a crash from `Inspector.targetCrashed` on its session (no target discovery is switched on); reject commands to a session that is gone with `CdpError('detached')` instead of waiting for a timeout.
- [ ] Tests on the fake connection: attach order, setup before resume, a throwing setup, detach during a command.
- [ ] Real-Chrome tests: the `frames` fixture gives three documents, with the middle one as its own target; a page with a dedicated worker attaches the worker; a `sandbox` iframe attaches; the context's cookies are gone after disposal.
- [ ] Document in the README which Chrome flags the tests rely on, and record in the pull request whether `IsolateSandboxedIframes` stays off in the product (see the risks).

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

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

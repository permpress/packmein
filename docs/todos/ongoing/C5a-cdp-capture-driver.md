# C5a: Capture the top frame through the injected bundle in an isolated world

| Field | Value |
|---|---|
| ID | `C5a` |
| Status | `ongoing` |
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

- [ ] Generate a random 16-byte hex name for the world and one for the hook property, per capture, from `crypto.getRandomValues`. B10's design prepends the mode and the property name to `INSTALL_SCRIPT`; this driver does that with mode `'isolated-world'`.
- [ ] Per page target (C1b `setup`), call `Page.addScriptToEvaluateOnNewDocument({ source, worldName, runImmediately: true })` before navigation. Find the world's context through `Runtime.executionContextCreated` where `auxData.frameId` is the main frame and `name` is the world name; fall back to `Page.createIsolatedWorld` for a document that was already loaded (an endpoint Chrome may hand over a loaded page).
- [ ] After C3's wait, evaluate `INJECTED_SCRIPT` in that context. Check that the hook is present and frozen before calling `walk`; if not, raise `CdpError('hook-missing')`, which C9b maps to a failure with a stated reason (see the risks).
- [ ] Read the result. Proposal: keep `walk`'s return value in the isolated world under a third random name; read its JSON in slices of at most 4 MiB through `Runtime.callFunctionOn` (E8 found chunks of 4 to 16 MiB cheap; one message of 100 MiB hung). B10's `walk` returns the whole result in one value; if it cannot be held that way for a 100,000-node page with 1 MiB text nodes, the slice reader is needed. Record the largest result measured.
- [ ] Turn the result into the item stream B8 documents: the walker's records, in order, as an `AsyncIterable`. The driver does not judge or alter them.
- [ ] Call `pack` with `route: 'chrome'`, `getters` and `flags` from the walk, `url` and `finalUrl` from C3, and the Chrome verifier. Chrome-backed verifier: `parseTree`'s source is sent with the text in one `Runtime.evaluate` (skeletons are small: tokens stand in for resource bytes). A skeleton over 32 MiB (proposal, a third of the limit that hung) is refused with `INVALID_INPUT` until C10.
- [ ] Release the world, the page and the context when `pack` ends, also on failure and on abort.
- [ ] Test the first fixture, then the hostile ones below.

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

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

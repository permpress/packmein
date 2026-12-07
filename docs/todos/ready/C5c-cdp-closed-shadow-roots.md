# C5c: Resolve closed shadow roots with the protocol and hand them to the walker

> **On hold.** This todo needs the shadow-tree todo of plan section 9.2, rows 11 onward, which is not written yet. It fixes how the `closedShadowRoot` hook is called. When it exists, add it to `Depends on` below and replace this banner with a line that names it. Until then `Depends on` is incomplete, and this banner overrides it (see the [todos README](../README.md)).

| Field | Value |
|---|---|
| ID | `C5c` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 7.1 and 9.4 (row C5c) |
| Depends on | C5a, C5b |
| ADRs | None |
| Branch | `feat/c5c-cdp-closed-shadow-roots` |
| PR title | `feat(cdp): resolve closed shadow roots before the copy` |
| Size | S (planned 200 lines with tests) |
| PR | — |

## Goal

Resolve shadow roots that page script cannot reach, with the protocol, before the synchronous copy, and hand them to the walker. The existing `shadow` fixture has only open roots, so this todo adds `shadow-closed`.

## Context

- Plan section 5.1: "resolve closed shadow roots, copy state". The host supplies the hook that opens a closed shadow root. [E2](../../research/capture-engine/hostile-round-trip.md): "the serializer cannot see a closed shadow root from page script".
- [Clean getters (E10)](../../research/capture-engine/clean-getters.md) and [B10](../done/B10-page-walker-and-bundle.md): the shadow todo "adds a page-world hook for closed shadow roots, which must run before page code". The walker's `closedShadowRoot` hook is only typed in B10.
- C5b: frames and their sessions. A closed root may sit inside a cross-origin frame, and is then resolved through that frame's session.
- [C5e](../done/C5e-report-partial-for-unreadable-closed-roots.md): until this todo is built, `captureTopFrame` adds one `shadow-root-dropped` loss that counts the closed hosts (`packages/cdp/src/closed-hosts.ts`). When this todo reads a root, that loss must go for the hosts it read. Add that to its steps and tests when the hold lifts.

## Scope

**In scope:** finding closed roots with CDP, handing them to the walker's registry, a limit on hosts, and the `shadow-closed` fixture.

**Out of scope:** frames (C5b); resource bytes (C6a, C6b); the shadow-tree todo's walker work.

## Target files

| File | Change |
|---|---|
| `packages/cdp/src/closed-roots.ts` | (new) find closed roots with CDP, hand them to the in-page registry |
| `packages/harness/fixtures/shadow-closed/` | (new) `page.html`, `saved.html`, `fixture.json`: closed roots with a slot and a nested closed root, one inside a cross-origin frame; the existing `shadow` fixture holds no closed root |
| `packages/harness/test/cdp-capture-shadow.test.ts` | (new) the `shadow-closed` fixture and the `shadow` fixture |

## Steps

- [ ] Closed shadow roots, proposal: before the walk, ask `DOM.getDocument({ depth: -1, pierce: true })` for every shadow root and its type. For each closed one, `DOM.resolveNode` the host and the root into the frame's isolated world. Call the walker's registration function with both objects (`Runtime.callFunctionOn` with `objectId` arguments). The walker's `closedShadowRoot` lookup is then a plain synchronous map read. If the registry shape differs, follow the shadow todo.
- [ ] Count: a page with more than 10,000 shadow hosts is refused with `INVALID_INPUT` naming the limit (proposal; the walker has its own node limit).
- [ ] Tests: the `shadow-closed` fixture, then the cases below.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A page with 10,001 shadow hosts | `INVALID_INPUT` naming the limit |
| A closed shadow root with a slot and a nested closed root | Both resolved; the `shadow-closed` fixture's `chrome` expectation holds |
| A page script that replaces `attachShadow` to hide roots | CDP still reports the root; the record has it |
| `shadow` host inside a cross-origin frame | Resolved through that frame's session |

## Acceptance criteria

The `shadow-closed` fixture meets its `chrome` expectation with the product client, including a root inside a cross-origin frame.

## Tests

At least 5 cases in `packages/harness/test/cdp-capture-shadow.test.ts`. Planted fault: skip closed roots, and show that the `shadow-closed` test fails.

## Verification

```sh
node --test packages/harness/test/cdp-capture-shadow.test.ts
make ci
```

## Docs to update

`packages/cdp/README.md`, `docs/agents/layout.md`, plan section 9.4 and, if the frames todo changed the walker's shape, section 5.1.

## Risks and open questions

- **Dependency on an unwritten todo.** Named in the banner. If the shadow todo changes how the walker looks roots up, adapt the registry call here.
- **Closed-root hand-off by object id.** Passing object references into an isolated world works in CDP, but it was not tested for roots inside out-of-process frames. The first test here is that case.
- **Timing of the root lookup.** `DOM.getDocument` with `pierce` costs time on big pages. C13 measures it on a 100,000-node page.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

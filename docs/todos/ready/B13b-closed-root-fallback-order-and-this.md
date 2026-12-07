# B13b: Test the closed-root fallback order on Node and call the host's hook with `this` undefined

> **Decided 2026-12-07 (D168).** A `ShadowRoot.host` getter that the page replaced before a late install keeps `shadow-root-dropped`, and the host's `closedShadowRoot` hook is called with `this` undefined.

| Field | Value |
|---|---|
| ID | `B13b` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (shadow trees, follow-up); decisions D153, D154, D168 |
| Depends on | B13a |
| ADRs | None |
| Branch | `fix/b13b-closed-root-fallback-test` |
| PR title | `fix(browser): call the closedShadowRoot hook with no this and test the fallback order` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

B13a's record has two items: no test pins the fallback order without Chrome, and the host's hook is called with the walk options as `this`, where B13 passed the lookup object. Make the call pass `this` as undefined (D168), and add a Node unit test of `closedRootsFor` with a stub `Installed`, so the order is checked on every machine. D168 also keeps the behaviour that a `ShadowRoot.host` getter replaced before a late install drops the open root with `shadow-root-dropped`; pin it with a test.

## Context

- [B13a](../done/B13a-closed-root-fallback-and-attack-pages.md), "Deviations" and "Open".
- `packages/browser/src/walk.ts`: `closedRootsFor` (about line 832) calls the host's hook through `saved.call(hook, options, [element])`; the `options` argument is the `this`.
- `packages/browser/src/closed-roots.ts`: the tracker's lookup.
- No fake-DOM walker exists, so the Chrome tests skip under Bun; a stub `Installed` needs no DOM.

## Scope

**In scope:** `this` undefined for the hook call; a Node unit test of the fallback order; one Chrome row for the replaced `ShadowRoot.host` getter on a late install; README note.

**Out of scope:** a fake-DOM walker; changes to the order itself (D153).

## Target files

| File | Change |
|---|---|
| `packages/browser/src/walk.ts` | call the hook with `this` undefined; export `closedRootsFor` for the test only if the package already exports internals for tests, otherwise test it through a narrow seam |
| `packages/browser/test/closed-roots-for.test.ts` | (new) the order, with stubs |
| `packages/harness/test/snapshot-shadow.test.ts` | the late `host` attack row |
| `packages/browser/README.md` | the hook is called with no `this` |

## Steps

- [ ] Check the dependency: `ls docs/todos/done/B13a-*.md` lists the file.
- [ ] Change the call so a hook reading `this` sees `undefined`. Check how `saved.call` passes `this`.
- [ ] Write the stub test (rows below). The stub `Installed` has a tracker whose `lookup` records calls and an `isIntact` you can set.
- [ ] Add the Chrome row: a page replaces the `ShadowRoot.host` getter, then a late install walks it. Expected: the open root is dropped with `shadow-root-dropped`, as D168 says.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| Hook returns a root | That root; the tracker is not asked |
| Hook returns `null` | The tracker's answer |
| Hook returns `undefined` | The tracker's answer |
| Hook returns `null`, no tracker | `null` |
| Hook throws | Unreadable; the tracker is not asked |
| Hook returns a non-`ShadowRoot` value | Refused as unreadable; the tracker is not asked |
| Hook reads `this` | `undefined` |
| No hook | The tracker itself |
| `isIntact` with no tracker | `true` |

## Acceptance criteria

The stub test runs under Node and Bun and covers every row. The Chrome row passes. Existing B13a tests still pass.

## Tests

9 stub rows, 1 Chrome row. Planted fault: swap the order (tracker first); the "Hook returns a root" and "Hook returns a non-`ShadowRoot` value" rows fail.

## Verification

```sh
pnpm --filter @packmein/browser exec node --test test/closed-roots-for.test.ts
make check
make test
```

## Docs to update

`packages/browser/README.md`; B13a's "Deviations" line on `this` points here.

## Risks and open questions

- A host hook written for B13a that reads `this` as the options would break. Nothing ships yet (no changeset, D23).

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

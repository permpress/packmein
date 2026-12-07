# B13: Walk open and closed shadow roots

> **Decided 2026-12-05 (D59).** The owner chose 'A report field, no loss (Recommended)'. This todo adds an optional report field that says whether closed shadow roots were tracked (name proposed, like `getters`), and a closed root written open reports no loss.

| Field | Value |
|---|---|
| ID | `B13` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.7, 7.2 and 9.2 (row 11 onward, shadow trees); decision D22 |
| Depends on | B10 |
| ADRs | None |
| Branch | `feat/b13-shadow-roots` |
| PR title | `feat(browser): walk open shadow roots and track closed ones` |
| Size | M planned (about 250 lines of source, 400 of tests); expect L |
| PR | — |

## Goal

Stop dropping shadow trees. The walker emits a `shadow` operation and the root's children for every open root. For closed roots it reads through the `closedShadowRoot` hook: a page-world tracker in the early script, or the host's own on the Chrome route. A new `shadow-plain` fixture then passes through the bundle, and the loss `shadow-root-dropped` that B10 adds disappears from pages whose roots were read.

## Context

- [B9b](B9b-serializer-shadow-and-frames.md): the serializer writes a root as `<template shadowrootmode="open">` first in the host, whatever the page's mode was. A closed root written open reports no loss (an open owner question). Hosts a parser cannot attach to lose the root with `element-dropped`.
- [B10](B10-page-walker-and-bundle.md): the host is "recorded without it" and `shadow-root-dropped` is added. "The shadow todo adds a page-world hook for closed shadow roots, which must run before page code." `ClosedShadowRootOf` is typed there.
- [E2](../../research/capture-engine/hostile-round-trip.md): the serializer cannot see a closed shadow root from page script; a closed root case ran its handler and made a request, so the verifier rejects closed roots.
- [E1](../../research/capture-engine/offline-output.md): declarative shadow roots pass in three engines. The shadow-only `@font-face` failure is [B12d](../ready/B12d-fonts.md)'s.
- Plan section 5.1: closed roots are resolved before the synchronous copy; the host supplies a hook that opens them.
- `fixtures/shadow` carries a `style` in its root, whose capture is [B11d](../ready/B11d-walker-reads-stylesheets.md)'s. This todo uses its own fixtures without CSS.

## Scope

**In scope:** `walk` of open roots (nested, on any host the serializer accepts); the page-world closed-root tracker in the install script for `new-document` mode; the hook call; the report for a root that cannot be read; fixtures `shadow-plain` and `shadow-closed`.

**Out of scope:** stylesheets of a root ([B11d](../ready/B11d-walker-reads-stylesheets.md)); font hoisting ([B12d](../ready/B12d-fonts.md)); the Chrome host's route to closed roots through the debugging interface (the Chrome step); extension worlds (the extension step); a loss for closed roots written open (open question below).

## Target files

| File | Change |
|---|---|
| `packages/browser/src/walk.ts`, `getters.ts` | read `shadowRoot` through the saved getter; emit `shadow` ops; recurse into the root's children |
| `packages/core/src/report.ts`, `packages/browser/src/install.ts` | (D59) the optional report field `shadowRoots` (`tracked` or `open-only`, proposed name), set by the install mode; a closed root written open adds no loss |
| `packages/browser/src/closed-roots.ts` | (new) the tracker: wraps `Element.prototype.attachShadow` in the page world, stores closed roots in a `WeakMap`, returns the original's result |
| `packages/browser/src/install.ts`, `install-entry.ts` | in mode `new-document`, install the tracker before page scripts and expose the lookup on the frozen hook object |
| `packages/browser/src/hooks.ts`, `snapshot.ts` | `closedShadowRoot` comes from the hook object, or from `SnapshotHooks` when the host gives one; add the `hooks` parameter if [B12b](../ready/B12b-page-fetch-and-images.md) has not |
| `packages/harness/fixtures/shadow-plain/`, `shadow-closed/` | (new) pages, `saved.html`, `fixture.json` |
| `packages/harness/test/snapshot-shadow.test.ts` | (new) |
| `docs/agents/layout.md`, `packages/browser/README.md` | document the tracker and what it changes in the page |

## What it does (proposals)

- **Open root.** Read `shadowRoot` through the saved getter. Emit one `shadow` op (`mode: 'open'`), then the root's children with `parent` equal to the shadow id, then the host's light children as ordinary children, as the serializer expects.
- **Closed root.** In `new-document` mode the install script wraps `attachShadow` (frozen, same `name` and `length`, `toString` answered through the saved native one). It stores each closed root by host in a `WeakMap` made at install, whose `get` and `set` are saved and called through the saved `Reflect.apply`. E10 found that `Map` and `Set` can be tampered with by the page after install; the saved methods close that, and a test replaces `WeakMap.prototype.get` after install to show it. The walker asks the lookup for hosts with no open root and records a found root as `mode: 'closed'`.
- **Isolated world.** The tracker must run in the page's world, which the isolated walker cannot read. The Chrome host resolves closed roots through the debugging interface and passes a `closedShadowRoot` hook (Chrome step). Until then an isolated-world run sees open roots only.
- **Late injection.** A closed root created before the script ran cannot be seen, and no loss can name it. The report field of D59 says so: it tells the caller that closed roots were not tracked.
- **Unreadable.** A root the walker saw but could not read, because the hook threw, adds `shadow-root-dropped` as B10 defines it.
- **Order and ids.** Ids count in document order with the root's nodes before the host's light children.

## Steps

- [x] Replace B10's drop of open roots with the read; keep `shadow-root-dropped` only for unreadable roots.
- [x] Add the report field of D59 and set it from the install mode; test that a closed root written open adds no loss and that a late or isolated walk reports `open-only`.
- [x] Write `closed-roots.ts` under E10's call rules (frozen, native-looking, no side effect on import) and test it against E10's attacks on `attachShadow`.
- [x] Write the fixtures and the end-to-end test.
- [x] Run the `shadow-closed` test in `new-document` mode, in the page's world, since the isolated-world runs of B10 cannot read the tracker. `shadow-plain` runs in both modes.
- [x] Run the offline check of the saved files in Firefox and WebKit (B6).
- [x] Say in the README what the tracker changes in the page: one wrapped function.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `shadow-plain` fixture (open, nested, slotted, no style) | Text, boxes, pixels, resources and state score 1; no losses |
| A closed root created after the install script | Read, written open; its text appears |
| A closed root created before a late injection | Not seen; its text is missing; the text score is below 1; a known limit |
| Any walk, D59 | The report field says `tracked` in `new-document` mode and `open-only` in the isolated and late modes; a closed root written open adds no loss in every mode |
| A host that cannot take a root (`input`) | The serializer drops the root with `element-dropped` |
| Root on a custom element with a valid name | Written; its text keeps order |
| Nested roots 3 deep | All written; ids in order |
| Slotted content with a named slot | The slotted child stays a light child of the host |
| A page that replaces `attachShadow` after install | Roots it makes after the replacement may be missed; the run follows E10's flags |
| `slotAssignment: 'manual'` and `slot.assign()` | Content may show in the wrong slot; the fixture records the result; not detected |
| `shadowRoot` getter replaced by the page | The saved getter is used; same result (E10) |

## Acceptance criteria

`shadow-plain` and `shadow-closed` pass the harness measures and the offline check in Chromium, Firefox and WebKit. The tracker leaves the page's tree unchanged. E10's attack pages still read the true tree.

## Tests

The end-to-end tests above and unit tests for the walker rows (at least 15 cases). Measures: text (order), boxes, pixels, offline. (State of a control in a root is scored in [B16](../ready/B16-canvas-to-image.md), after [B15c](../ready/B15c-walk-form-state.md).) Planted fault: skip the root's children and show the text score fail inside the shadow tree.

## Verification

```sh
node --test packages/harness/test/snapshot-shadow.test.ts
make ci
```

## Docs to update

Plan sections 5.1 and 9.2, B10's note about the page-world hook, `docs/agents/layout.md`, `packages/browser/README.md`.

## Risks and open questions

- **Wrapping `attachShadow`** changes a built-in. Some pages test `toString`. Not measured on real pages. Alternative: only the Chrome step reads closed roots, and the page route reports open roots only.
- **Decided (D59):** a closed root written open reports no loss, and a page capture tells the caller whether closed roots were tracked through a report field. Proposed name `shadowRoots`, with the values `tracked` (the early hook ran in the page's world, so closed roots were seen) and `open-only` (an isolated world or a late install, so closed roots were not tracked). The field is absent when no walk ran. The name and values are ours, like `getters`.
- **Manual slot assignment** is not read; unsolved.
- **A forged tracker entry** (a page calls `attachShadow` on a node it controls) adds page content only, which the serializer judges like all of it.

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

- **Open roots.** `readTree` records each open shadow root as a `shadow` operation, then the root's children, then the host's light children. A root takes an id from the same counter as elements and text and counts toward `limits.nodes`. Empty roots, roots on `html` and roots on a host with no light children are handled by one stack with a resume entry per root. `shadow-root-dropped` is now only for a root the walker found but could not read.
- **Closed roots.** `closed-roots.ts` wraps `Element.prototype.attachShadow` once, in the install script of `new-document` mode, with a `Proxy` of the native function. The wrapper treats a root as closed when the element's saved `shadowRoot` getter returns `null`. It never reads the page's `mode` argument. Roots go into a `WeakMap` whose `get` and `set` are saved. `isIntact` says whether the page has since replaced the wrapper.
- **Host hook.** `WalkOptions.closedShadowRoot` and `snapshot(document, options, hooks)` take the host's lookup, read as an own data property. A lookup answer is accepted only when the saved `ShadowRoot.host` getter names the element, so an element, a forged object, a Proxy or another host's root is refused and counted as unreadable. The host's `closedShadowRoot` function replaces the install script's lookup whole.
- **Report.** `Report.shadowRoots` is `tracked` or `open-only` (D59). `pack` copies it. A closed root written open adds no loss. The Chrome route (`@packmein/cdp`) passes the field through and reports `open-only`.
- **Fixtures and tests.** `shadow-plain` (open, nested three deep, a named slot, a custom element) and `shadow-closed` (closed roots made by script, nested, on a custom element, inside an open root). `snapshot-shadow.test.ts` has 27 cases; `closed-roots.test.ts` has 7 unit cases; `snapshot-walk.test.ts` was updated. Both fixtures pass the offline check in Chromium, Firefox and WebKit and score like their hand-written files.

### What B14 can rely on

- Ids and parents: a shadow root has its own id from the counter that elements and text use. Its children have `parent` equal to that id. A host's light children come after the root's, with `parent` equal to the host.
- `readTree(document, saved, nodeLimit, closedRoots)` is the per-document reader. Call it for each frame's document with that frame's saved getters (`readGetters(frameWindow)`), and pass the closed-root lookup you want used. Shadow roots inside a frame are then read the same way.
- `WalkOptions.closedShadowRoot` and `SnapshotHooks.closedShadowRoot` exist, and `snapshot` and `snapshotWith` already take a `hooks` argument (default `{}`). B14 adds `captureFrame` to `SnapshotHooks` and reads it from the same place.
- The early hook's lookup is not on the frozen hook object. A child frame has its own install, with its own tracker, which the parent cannot reach. A parent that walks a same-origin child through `contentDocument` therefore reads that child's open roots and not its closed ones, unless the host passes `closedShadowRoot`. Say so in B14's report, or give the child's hook an answer through its own `walk`.
- `WalkResult.shadowRoots` is `open-only` for any walk with no tracker and no host hook. B14 should keep one value for the whole capture: a frame whose closed roots were not tracked makes the report `open-only`.

### Deviations

- **The lookup is not exposed on the hook object** (the todo said to expose it). A page that finds the hook's name could otherwise get live closed roots and change them. The hook's own `walk` closes over the tracker. This was a round-two review finding.
- **The wrapper is a `Proxy`, not a function with its own `toString`.** Its `name`, `length` and property flags are the native ones. `toString` prints `function () { [native code] }` (V8 leaves out the name), not `function attachShadow() { [native code] }`. A thrown error carries one extra stack frame.
- **`shadowRoots` is `open-only` when the page replaced the wrapper**, even when the page's function calls ours and every root is still kept. The check is conservative. A swap and a swap back is not seen.
- **A shadow root counts toward `limits.nodes`.** Core counts only elements and text there, but the record bound counts every operation, so the walker follows the stricter one.
- **The planted fault** empties the shadow templates in the written file (not the walker): the text score then fails, which shows the measure sees text inside a root.
- The fixtures' `saved.html` follow different conventions: `shadow-plain` is flattened like `shadow`; `shadow-closed` keeps declarative open templates. Both score the same.
- The `shadow-closed` fixture lists `element-dropped-by-policy` for its script on every route. A node-only test of the `input` row was not added: a walk cannot make a root on `input`, and `core/test/serialize.test.ts` covers the serializer's drop.

### Known limits (written in the browser README)

`tracked` means the lookup was there, not that it found every closed root. The README lists them too, without the last two. Not seen: roots the HTML parser makes from `<template shadowrootmode="closed">`, roots made by `setHTMLUnsafe` or by cloning a host with a clonable root, roots made through another realm's `attachShadow` (an `iframe`'s), roots made before a late injection, and manual slot assignment. A document-start script that ran before ours could also hide a root.

### Reviews

- **Round one, Opus, single area (walker and tracker against a hostile page): 10 findings.** Fixed: `isIntact` read an inherited `value` (a page could run code and fake `tracked`); `snapshot` took a `closedShadowRoot` from `Object.prototype`; an open root was not checked against its host; wording of the Proxy's `toString`. Documented: what `tracked` does not promise, and that a host hook runs twice on a late walk.
- **Round two, Opus, independent, whole diff: 15 findings.** Fixed:
  - the lookup on the hook object;
  - the Chrome route's missing `shadowRoots`;
  - a test that poisoned a shared session;
  - the isolated-world test that made no closed root;
  - the new fixtures missing from the saved-fixture checks;
  - a claim that the late text score falls below 1, which had no test;
  - the exact `toString`.

  Not done: adding shadow trees to the E10 attack pages (`BASE_BODY`); a positive test that passes a real `closedShadowRoot` through `snapshot` (only the walk option is tested, since the bundle's `run` takes no hooks); a test of the iframe-realm miss.
- **Readability review**, fresh Opus subagent given only the diff and the skill: 10 findings, fixed in the separate `refactor` commit. One was a real bug (a host's light child read before its hook ran) and went into the round-two fix commit with a test.
- **Prose.** The record, README and PR body were drafted with the `writing` skill. A fresh subagent ran `writing-review` on all three (independent, not a self-review); its findings were fixed in the docs commit.

### Verification

- `pnpm run check-code` passes (Biome, knip, jscpd, core references, package direction, licences).
- Single files, each alone under `perl -e 'alarm N; exec @ARGV'`: `snapshot-shadow` 27 pass, `snapshot-walk` 28, `snapshot-text` 1, `snapshot-hostile` 7, `compare` 20, `boxes` 27, `pixels` 18 (one run failed under load average near 100 and passed alone), `deletions` 8, `manifest`, `text`, `server`, `reference` pass; browser unit tests and `core` report tests pass.
- `make ci` with Bun is the gate on GitHub's `code` job. Another agent's `make ci` was running and the load average was above 50, so the local `ci-queue.sh` was not used.

### Open

- The owner questions are in the PR and the hand-back report.

### Owner decisions (2026-12-07, D151 to D156)

- **`tracked` stays as built (D151).** It means that the lookup was installed. The gap is documented, with no rename and no wider wrapping.
- **The lookup stays off the hook object (D152).** A frame gets closed roots only through a host-supplied `closedShadowRoot`.
- **A `null` from the host falls back to the tracker (D153), and suspect getters make `shadowRoots` `open-only` (D154).** [B13a](../ongoing/B13a-closed-root-fallback-and-attack-pages.md) builds both.
- **The detail text is confirmed (D155).** `shadow-root-dropped` says 'shadow roots that could not be read'.
- **The attack pages and the hook test move to B13a (D156).** The two items that the round-two review left undone are now in that todo.

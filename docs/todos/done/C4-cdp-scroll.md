# C4: Scroll the page to load lazy content, then put it back

> **Decided 2026-12-05 (D81).** The owner chose 'Known limit now, decide after the real-page run (Recommended)': lazy content that a scroll stop leaves unloaded, inside frames or scroll containers or past the bound, is a documented known limit with no loss for now. Whether it needs a loss is decided after the real-page run (C14).

| Field | Value |
|---|---|
| ID | `C4` |
| Status | `ongoing` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.3 and 9.4 (row C4) |
| Depends on | C3 |
| ADRs | None |
| Branch | `feat/c4-cdp-scroll` |
| PR title | `feat(cdp): scroll a page to load lazy content` |
| Size | S (planned 200 lines with tests) |
| PR | — |

## Goal

Implement `scroll` for the Chrome route. Scroll from the top to the bottom in steps that let lazy images, `loading="lazy"` frames and scroll-triggered content load. Wait for the network to settle after each step, stop at a bound, and return to the original position before the copy. Plan section 5.3: scrolling is on by default when driving Chrome.

## Context

- Plan section 5.3 (option table): `scroll` is "Yes" when driving Chrome; `timeouts.scrollMs`. Section 5.1: "optional scrolling, one synchronous copy of live state". Plan section 3: Monolith lesson, "scrolling limits".
- [E3](../../research/capture-engine/byte-retrieval.md) did not test scrolling or lazy loading ("Not tested"), and the page loads there were "without scrolling". So this todo has no measured numbers to take; every number below is ours.
- C3 gives the waiting. With scripts off, the page's own scripts never run, so a page-made `IntersectionObserver` never exists (E3's observers ran in the isolated world, not the page). Only native `loading="lazy"` loads then.

## Scope

**In scope:** `scrollThrough(page, options)`: input events from the host, the stop rules, the restore; a fixture with lazy content; tests with scripts on and off.

**Out of scope:** scrolling inside nested scroll containers and frames beyond the top document's own scroll (listed as a loss risk below); infinite feeds beyond the bound; clicking "load more" (never done: no interaction with a page beyond scrolling).

## Target files

| File | Change |
|---|---|
| `packages/cdp/src/scroll.ts` | (new) `scrollThrough` |
| `packages/cdp/src/index.ts` | exports |
| `packages/harness/fixtures/lazy/` | (new) `page.html`, `fixture.json`, `saved.html`: a tall page with `loading="lazy"` images, an `IntersectionObserver`-driven section, and an endless feed; images are drawn by `assets.ts` |
| `packages/harness/src/assets.ts` | draw the lazy images |
| `packages/cdp/test/scroll.test.ts` | (new) fake-clock tests of the stop rules |
| `packages/harness/test/cdp-scroll.test.ts` | (new) real Chrome |

## Steps

- [ ] Read the layout with `Page.getLayoutMetrics` (`contentSize`, `cssVisualViewport`) in the isolated world's page; scroll by one viewport height per step (proposal) with `Input.dispatchMouseEvent` of type `mouseWheel` at the page centre. Wheel events reach the compositor like a reader's, which scripted `scrollTo` may not.
- [ ] After each step wait `whenQuiet(250)` (proposal) or until the step's own limit of 2,000 ms, whichever comes first.
- [ ] Stop when the bottom is reached and the content height did not grow in the last step, or at `scrollMs` (default 10,000, proposal), or after `maxSteps` (default 40, so 40 viewport heights; proposal). A stop at a bound adds the stop reason `scroll-limit`. Whether unreached lazy content is a loss (D27: a loss that drops content makes the file `partial`) is decided for now (D81): it is a known limit, and there is no loss. The owner decides again after the real-page run. `stopReason` holds one string, so a scroll stop does not replace `load-timeout` or `settle-timeout`: the earlier cause wins and the scroll stop is added in the loss-free `detail` of the report only if C9b gives it a place.
- [ ] Scroll back to the original offset (0 for a new page) with the same wheel input, then wait for one quiet window. Sticky headers and scroll-linked styles then match the top of the page when the copy runs. Record in the README that scrolling changes the page (plan 5.3).
- [ ] Never scroll when `scroll: false`; the default when driving Chrome is `true`.
- [ ] Do not hold a page that is hidden: assert that the page is `visible` (headless new reports it so). A test checks `document.visibilityState`.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A page shorter than the viewport | No wheel event is sent; immediate return |
| A page with ten `loading="lazy"` images below the fold | All ten are in the request table after scrolling |
| An `IntersectionObserver` that adds a section when its marker is seen | The section is in the copy |
| An endless feed that grows by a screen on each step | Stops at `maxSteps` with `stopReason: 'scroll-limit'` |
| `scrollMs` of 500 on a slow page | Stops by the clock; the page is restored |
| A page that scrolls itself back to the top whenever it is scrolled | The loop ends at the bounds; no crash |
| `scroll: false` | No input events are sent |
| `javascript: false` | Only native `loading="lazy"` images load; the observer-built section does not appear, which is the option working |
| A page with `scroll-snap` or a sticky header | The restored offset is 0 and the sticky element is at its starting place |
| A scroll container inside the page (not the document) | Not scrolled; the README names it as a known limit |
| A frame with its own tall content | Not scrolled in this todo (known limit; listed below) |

## Acceptance criteria

On the `lazy` fixture, the capture with scrolling holds every lazy image and the observer section, and one without scrolling does not (the difference proves the scroll did the loading). The page's offset is 0 at the copy. No more than `maxSteps` wheel events are sent.

## Tests

Fake-clock unit tests of the stop rules (at least 6 cases). Real-Chrome tests: at least 5 of the rows above, with the `lazy` fixture. Planted fault: skip the restore, and show that a test comparing the first box of a sticky header fails.

## Verification

```sh
pnpm --filter @packmein/harness assets
node --test packages/harness/test/cdp-scroll.test.ts packages/harness/test/assets.test.ts
make ci
```

## Docs to update

`packages/cdp/README.md`, plan section 9.4.

## Risks and open questions

- **All numbers are guesses.** E3 did not measure scrolling. C13 and the real pages of C14 are the first real measurements; the step size, the bound and `maxSteps` may change.
- **Frames and scroll containers: decided for now (D81).** Lazy content inside them stays unloaded, and the loss is silent. This is recorded as a known limit in the README. Whether a loss is needed is decided after the real-page run (C14).
- **Interaction.** Mouse wheel is the only input sent. No click, no key, no consent prompt dismissal (plan 5.6, no bypass).

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

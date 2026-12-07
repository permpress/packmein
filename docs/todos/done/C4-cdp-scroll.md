# C4: Scroll the page to load lazy content, then put it back

> **Decided 2026-12-05 (D81).** The owner chose 'Known limit now, decide after the real-page run (Recommended)': lazy content that a scroll stop leaves unloaded, inside frames or scroll containers or past the bound, is a documented known limit with no loss for now. Whether it needs a loss is decided after the real-page run (C14).

| Field | Value |
|---|---|
| ID | `C4` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.3 and 9.4 (row C4) |
| Depends on | C3 |
| ADRs | None |
| Branch | `feat/c4-cookies` |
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

- [x] Read the layout with `Page.getLayoutMetrics` (`contentSize`, `cssVisualViewport`) in the isolated world's page; scroll by one viewport height per step (proposal) with `Input.dispatchMouseEvent` of type `mouseWheel` at the page centre. Wheel events reach the compositor like a reader's, which scripted `scrollTo` may not.
- [x] After each step wait `whenQuiet(250)` (proposal) or until the step's own limit of 2,000 ms, whichever comes first.
- [x] Stop when the bottom is reached and the content height did not grow in the last step, or at `scrollMs` (default 10,000, proposal), or after `maxSteps` (default 40, so 40 viewport heights; proposal). A stop at a bound adds the stop reason `scroll-limit`. Whether unreached lazy content is a loss (D27: a loss that drops content makes the file `partial`) is decided for now (D81): it is a known limit, and there is no loss. The owner decides again after the real-page run. `stopReason` holds one string, so a scroll stop does not replace `load-timeout` or `settle-timeout`: the earlier cause wins and the scroll stop is added in the loss-free `detail` of the report only if C9b gives it a place.
- [x] Scroll back to the original offset (0 for a new page) with the same wheel input, then wait for one quiet window. Sticky headers and scroll-linked styles then match the top of the page when the copy runs. Record in the README that scrolling changes the page (plan 5.3).
- [x] Never scroll when `scroll: false`; the default when driving Chrome is `true`.
- [x] Do not hold a page that is hidden: assert that the page is `visible` (headless new reports it so). A test checks `document.visibilityState`.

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

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-06): scrolling shipped with one new stop, `stuck`

### What was built

- `packages/cdp/src/scroll.ts`: `scrollThrough(tab, options)` reads `Page.getLayoutMetrics`, sends `mouseWheel` events through `Input.dispatchMouseEvent` at the middle of the viewport, one viewport per step, and goes back to the offset it began at. It returns `{ stopReason, steps, restored }`. The stops are `fits`, `bottom`, `stuck` and `scroll-limit`.
- `captureTopFrame` scrolls after the wait and before the walk, unless `scroll: false` (default `true`), and returns the result as `scrolled`. `timeouts.scrollMs` (default 10 s) joined `resolveTimeouts` in `wait.ts`; `timer` is now exported from there.
- Fixture `lazy` (`page.html`, `feed.html`, `fixture.json`, `saved.html`) and ten generated tiles in `assets.ts`. The page has ten `loading="lazy"` images far below the fold, an `IntersectionObserver` section and a sticky header. The feed adds a screen whenever its end is within two screens.
- Tests: 21 fake-clock cases in `packages/cdp/test/scroll.test.ts` and 10 real-Chrome cases in `packages/harness/test/cdp-scroll.test.ts`. The real cases cover the lazy fixture with and without scrolling, scripts off, the endless feed, a short page, a sticky header, a container under the wheel, a page that scrolls itself back, `scrollMs` of 500 and the saved file.
- Planted fault, run once: skipping the restore failed the sticky-header test (20 instead of 100) and the offset-0 test. The fault was removed.
- No browser or core source changed, so the injected bundle was not rebuilt. No changeset (D23).

### Where the build departs from the todo

- **Layout read.** The todo says to read the layout "in the isolated world's page". `Page.getLayoutMetrics` needs no script, so it works with scripts off.
- **Dwell.** After a wheel event the scroll waits 100 ms before the quiet wait. Without it, a network that was quiet already made the wait return before the page had started its lazy loads.
- **New stop `stuck`.** A wheel that moves nothing on a page that does not grow ends the scroll. A scroll container under the middle of the viewport takes the wheel, and the loop would then run to `maxSteps` or `scrollMs`.
- **Soft failures.** A command that times out or errors, or a layout answer that is not usable, ends the scroll as `scroll-limit`. The restore is still tried, `restored` says whether it worked, and the capture goes on (D81 makes the scroll a known limit). Other errors fail the capture, and the restore is still tried.
- **Focus emulation.** As of December 2026, two runs of the 35 attack pages in three tabs of one Chrome left a wheel event unanswered for 30 seconds on two pages each. `Emulation.setFocusEmulationEnabled` while scrolling cured it in two runs. It is turned off again at the end.
- **Scripts off.** The todo expected only native lazy images to load. In Chrome 158 every `loading="lazy"` image loads at once when page scripts are off, so a scroll adds nothing there. A test pins this.
- **Scroll stop in the report.** The scroll stop is not added to `navigate`'s `stopReason` and nothing reaches the report.
- **Restore budget.** The restore may use 3 seconds past the scroll's time, and never more than half of the copy's reserve. The numbers are ours.
- **Fixture routes.** The harness reads every fixture live, without scrolling, and compares it with the `chrome` route (`reference.test.ts`, `open-live.test.ts`). So the `chrome` route of `lazy` holds the text without the observer section and no resources. `cdp-scroll.test.ts` adds the scrolled section and the ten tiles itself. The first CI run failed on this.

### Reviews

- Opus first round, two small reviews (source; tests and fixture). Fixed in the source:
  - two commands outside the guard;
  - a restore that ignored the deadline;
  - a wheel taken by something else;
  - scroll errors that skipped the driver's names;
  - the focus left on after an abort.
  Fixed in the tests: a scripts-off row that proved nothing, a lazy page inside Chrome's load distance, a feed that could look like a bottom, a container test that never touched the container, and weak fake-clock tests.
- Opus second round, independent. Fixed:
  - the restore is capped by the capture's deadline;
  - the quiet limit counts from after the pause, and `scrollMs` from the first read;
  - a refused focus command no longer blocks the scroll, and an abort gives the focus back;
  - `scrollMs` has an upper bound and `scroll` must be a boolean;
  - four tests that would pass with the feature broken now do not.
- Readability: a fresh subagent read the diff with the skill. Ten findings; seven fixed in their own commit (names, one home for the timer limit, a restore-deadline helper). Left alone: splitting the closures of `scrollThrough`, which share the clock, signal and deadlines.
- Prose: reviewed by a fresh subagent with `writing-review`; its findings are fixed in their own commit.

### Open

- A crash during the scroll shows up only when the walk starts; `Inspector.enable` runs there.
- Content above the offset where the page was opened is never scrolled past. Lazy content inside frames and scroll containers stays unloaded, with no loss (D81).
- `scroll-snap` and a tall frame have no test.
- The numbers (40 steps, 10 s, 100 ms, 250 ms, 2 s, 3 s) are ours until the real-page run.
- `make ci`: the GitHub `code` job is the gate, and the pull request names the local run that preceded it.

### Owner decisions (2026-12-07, D157 to D159)

- **`stuck` is listed in the plan (D157)** next to `scroll-limit`, with no loss (D81).
- **Both open edges stay as built (D158).** A supplied endpoint skips focus emulation, and a crash during the scroll shows up only when the walk starts.
- **The README line is enough (D159)** for scrolling with scripts off.

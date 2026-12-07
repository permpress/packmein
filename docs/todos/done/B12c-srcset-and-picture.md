# B12c: Embed the image a `srcset` or `picture` chose

| Field | Value |
|---|---|
| ID | `B12c` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.7 and 9.2 (row 11 onward, resources) |
| Depends on | B12b |
| ADRs | None |
| Branch | `feat/b12c` |
| PR title | `feat(browser): embed the chosen srcset or picture candidate` |
| Size | S to M planned (about 150 lines of source, 300 of tests); expect M |
| PR | — |

## Goal

Plan section 5.7 removes every `srcset` and `imagesrcset` that is not embedded, so a page that gives an image only through `srcset` or `picture` would lose it. After this todo the walker writes the candidate the browser chose as the `src` handle of the `img` and drops the other candidates by rule. A responsive image is then embedded once, with no content loss.

## Context

- [B9a](../done/B9a-serializer-documents.md): `srcset` and `imagesrcset` are in the dropped lists (`sizes` is not, and is written today); `srcset` and `ping` are violations whatever they hold in B9d's scan (D28), so no file may carry a `srcset`. The serializer's slots are `img src`, `video poster` and the media sources.
- [E1](../../research/capture-engine/offline-output.md): remote `img srcset` and `picture source srcset` made a request in Firefox even under the file's policy, in a shadow template as well.
- [B12b](../done/B12b-page-fetch-and-images.md): `img src` handles and `createPageFetcher`.
- `fixtures/image` has no `srcset`; this todo adds a fixture.

## Scope

**In scope:** `img` with `srcset`, `sizes`, `picture > source`; the choice from `currentSrc`; removal of `srcset`, `sizes` and the `source` elements of a `picture` (a `picture` stays as a wrapper holding one `img`); the fixture.

**Out of scope:** art direction on another viewport (one image is kept); `link rel=preload imagesrcset` (`link` is dropped by policy).

## Target files

| File | Change |
|---|---|
| `packages/browser/src/walk.ts` | for an `img` with `srcset` or inside `picture`: `src` handle from `currentSrc`; omit `srcset`, `sizes`; omit `picture > source` elements |
| `packages/core/src/serialize.ts` | `picture` and `source` rules: a `source` whose parent is `picture` is dropped without loss when the walker already chose; otherwise `source` stays a media element child |
| `packages/harness/fixtures/srcset/`, `packages/harness/src/assets.ts` | (new) `page.html`, `fixture.json`, `saved.html`; the two PNG sizes are built in `assets.ts` (the repository holds no third-party asset) |
| `packages/harness/test/snapshot-srcset.test.ts` | (new) |

## Steps

- [x] Make the walker omit `srcset` and `sizes`, since it chose the image and that is a read, not a judgment. The serializer keeps dropping any `srcset` with `reference-dropped`, so a route that forgets cannot leak one. Add a serializer rule that drops `sizes` quietly when no `srcset` stands beside it.
- [x] Write the fixture with a `picture` (`media` and `type` sources) and an `img` with `srcset="a.png 400w, b.png 800w" sizes="800px"`, so the viewport and not the pixel ratio decides: at a ratio of 1 the browser picks `b.png`.
- [x] Make the walker and serializer change; end-to-end test.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `img srcset="a.png 400w, b.png 800w" sizes="800px"` with `currentSrc` b.png | `src` is b.png's handle; no `srcset`; one resource; no loss |
| `picture` with a `source media` that matches | The matched image is embedded; sources removed |
| `img` with `srcset` and no `src` | Same |
| `sizes` present | Omitted |
| `currentSrc` empty (image not loaded) | A failed handle for the first candidate; `resource-unreadable` |
| A route that leaves `srcset` in the records | Serializer drops it with `reference-dropped` (existing rule) |
| `picture` with SVG candidate | The chosen candidate is refused (`media-type-refused`) |

## Acceptance criteria

The `srcset` fixture passes the resources, boxes and pixels measures with the chosen image, and the output has no `srcset`, `sizes` or `source` under a `picture`.

## Tests

End-to-end in Chrome through the bundle; unit tests of the walker rows (at least 10 cases). Measure: resources by hash (the unchosen image is not required), boxes, pixels. Planted fault: embed `a.png` while Chrome chose `b.png` and show the resources score fail.

## Verification

```sh
node --test packages/harness/test/snapshot-srcset.test.ts
make ci
```

## Docs to update

Plan section 5.7 (the srcset sentence), `docs/agents/layout.md`.

## Risks and open questions

- The viewport at capture decides the candidate; a reader on a larger screen sees a smaller image. Accepted by the plan's "as rendered"; the report should say so. Not decided: a loss entry for omitted candidates. Our reading: none, since it is no lost content.
- `object-fit` and `aspect-ratio` rules stay in CSS (B11d).

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-07)

An `img` that a `srcset` or a `picture` gave its image now embeds that one image, and the file keeps no candidate list.

### What was built

- `packages/browser/src/resource-requests.ts` (extends B12b's request list): an `img` is named by its `currentSrc`, which the browser sets to the chosen candidate. `claimImageWithoutSrc` covers an `img` with no `src` attribute whose image a `srcset` or a `picture` source chose. `firstCandidate` reads the first address of a `srcset` by index, so a page that replaced `String.prototype.slice` changes nothing.
- `walk.ts`: on an `img` and on a `source`, the walker leaves out `srcset` and `sizes`. An `img` without a `src` gets one, a handle for the chosen image. Its attribute count is checked once that `src` is added.
- `packages/core/src/serialize.ts`: `sizes` on an `img` or `source` is dropped quietly, since no file keeps a `srcset`. A `source` inside a `picture` is dropped with no loss when it holds no `srcset`, children or shadow root and the `picture` has an `img` with a `src`. Otherwise the drop is a `reference-dropped` loss, as before, so a route that forgets cannot lose a candidate silently. A `source` inside a `video` stays.
- Fixture `srcset` (page, `fixture.json`, four PNGs drawn in `assets.ts`), `snapshot-srcset.test.ts` (20 Chrome tests: 18 walker rows and two end-to-end, one the planted fault), serializer tests and `resource-requests.test.ts`. No new loss code, so `pack.test.ts` is unchanged.

### Results

The `srcset` fixture, saved through the bundle in Chrome, is `complete` with no loss, embeds `large.png` and `wide.png`, opens offline, and passes the text, resources, boxes and pixels measures. The planted fault (embed `small.png` where Chrome chose `large.png`) fails the resources score.

### Deviations and additions

- **No `saved.html`** for the fixture. The measures run on the file that the bundle saves, which is a stronger check than a hand-written file. `layout.md` says so. The `static` route lists the same two images; no test reads it.
- **The walker keeps the `source` elements** (without `srcset` and `sizes`), and the serializer drops them. The todo listed the walker as the place; the serializer rule needs the sibling `img`, so it decides.
- **`currentSrc` is the address of an image that failed too.** B12b used the resolved `src` for an image that had not loaded. The browser names the candidate it tried, so a failed `srcset` or `picture` image is reported under that address. For a plain `img` the two differ only while a new `src` is pending.
- **An empty `src`** no longer stops an image that a `picture` source showed. `input type=image` keeps the old rule.
- The todo says a failed handle for the first candidate when `currentSrc` is empty. That path is kept as a fallback and is only unit-tested.
- No changeset (D23). D25 limits hold: the extra `src` counts against `attributesPerElement`.

### Reviews

- Opus, round 1. Fixed: an empty `src` in a `picture` lost the image; a failed chosen candidate was reported under the wrong address; a long `source` `srcset` refused the capture; the extra `src` could pass `attributesPerElement`; `sizes` stayed beside a dropped `srcset`.
- Opus, round 2, independent. Fixed: the quiet source drop hid a `srcset` that reached the serializer; a lazy `picture` image with no `src` was lost with no loss; the limit check refused an `img` that needed no new `src`.
- Readability: a fresh Opus subagent given the diff and the skill. Ten findings (names, three comments, test tricks), fixed in their own commit.
- Prose: drafted with the writing skill and reviewed by myself with `writing-review` (a self-review, not independent).

### Open

- A first candidate used as the fallback is not resolved against the base address, so it can list as two requests with the same file under another spelling. A first candidate longer than `attributeLength` makes the whole `srcset` count as absent.
- A `picture` image off-screen and never chosen is reported `reference-dropped` (`srcset`), not as a failed resource with an address.
- A reader on a larger screen sees the image that the capture's viewport chose (the plan's "as rendered").
- The SVG candidate row rests on the existing `media-type-refused` rule and has no test of its own.
- Local checks: `pnpm run check-code`; the whole core and browser suites on Node (975) and Bun; `snapshot-srcset.test.ts` and `snapshot-image.test.ts` one at a time. No local whole-harness run; the hostile case that holds a remote `picture > source` runs on GitHub.

# B12c: Embed the image a `srcset` or `picture` chose

| Field | Value |
|---|---|
| ID | `B12c` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.7 and 9.2 (row 11 onward, resources) |
| Depends on | B12b |
| ADRs | None |
| Branch | `feat/b12c-srcset-and-picture` |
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

- [ ] Make the walker omit `srcset` and `sizes`, since it chose the image and that is a read, not a judgment. The serializer keeps dropping any `srcset` with `reference-dropped`, so a route that forgets cannot leak one. Add a serializer rule that drops `sizes` quietly when no `srcset` stands beside it.
- [ ] Write the fixture with a `picture` (`media` and `type` sources) and an `img` with `srcset="a.png 400w, b.png 800w" sizes="800px"`, so the viewport and not the pixel ratio decides: at a ratio of 1 the browser picks `b.png`.
- [ ] Make the walker and serializer change; end-to-end test.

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

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

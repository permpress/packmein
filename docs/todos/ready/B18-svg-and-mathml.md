# B18: Keep inline SVG, MathML and SVG images (decided: a staged path)

> **Decided 2026-12-05 (D65).** The owner chose 'Staged path (Recommended)': first `image/svg+xml` in `img` and CSS images after a sanitising pass in core, then allowlisted inline SVG, MathML last. The first stage is [B18a](B18a-sanitise-svg-images.md). The later stages are the later todos listed below; they are not written yet and wait for B18a's result.

| Field | Value |
|---|---|
| ID | `B18` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.2, 5.7 and 9.2 (row 11 onward) |
| Depends on | B10, B11b, B12b |
| ADRs | None |
| Branch | None (this todo is the umbrella; each stage has its own todo) |
| PR title | None |
| Size | Not built as one pull request |
| PR | — |

## Goal

Build, in stages (D65), how the engine treats SVG and MathML. Today every element outside the HTML namespace is dropped with `foreign-content-dropped` (B9a), the browser verifier's scan bans every element outside HTML and `noscript` (D28), and no resource slot takes `image/svg+xml`. A page's icons, logos and charts are often inline SVG, an `img` of an SVG file, or a CSS background SVG, so a real page would lose content that a reader sees.

## Context

- [B9a](../done/B9a-serializer-documents.md): "SVG and MathML: dropped with `foreign-content-dropped`; no plan row owns them." D27: that code drops content, so a page with one inline SVG is `partial`.
- D28 and [B9d](../done/B9d-browser-verifier.md): the scan bans foreign elements because they load through `href` or a CSS `url()`; SVG animation elements (`set`, `animate`) are banned by name.
- [E2](../../research/capture-engine/hostile-round-trip.md): namespace confusion made requests and ran code (`mglyph`, SVG `style` split by a tag inside `select`, SVG `mask` and `cursor` with remote `url()`). The first serializer allowed SVG and MathML by list under a parent where the parser can create them. The final rules reject the HTML-namespace lookalikes.
- [E7](../../research/capture-engine/browserless-verification.md): the narrow browserless form drops SVG.
- [E4](../../research/capture-engine/large-page-memory.md), item 9: verify anything that can hold markup or script before it becomes base64, such as SVG. [E8](../../research/capture-engine/skeleton-verification.md): SVG bytes under an image type were inert in the engines tried, which proves nothing for a labelled `image/svg+xml`.
- [B9e](../done/B9e-hostile-cases.md): the E2 cases `svg-foreign-img`, `svg-integration`, `svg-style-in-html` and `math-form-mglyph` were not ported.

## Scope

**In scope:** the staged path of option 4 below, one todo per stage.

**Out of scope:** CSS, resources, shadow trees, forms and frames, which no other todo of row 11 hands to this one.

## Options (decided: option 4, D65)

1. **Keep SVG and MathML dropped** and report it (today's behaviour). Cheapest; pages lose icons, charts and formulas; each such page is `partial`.
2. **Allowlisted inline SVG and MathML** (E2's list, with the namespace rules), with `href`, `style`, animation, `foreignObject` and `use` to other documents removed, and an SVG-aware check in the verifier. Keeps icons and formulas; needs new hostile cases and a larger scan.
3. **SVG as an image only:** accept `image/svg+xml` on `img src` and CSS images after a sanitizing pass in core, and leave inline SVG dropped.
4. **A staged path (chosen by the owner, D65):** option 3 first for files, then option 2 for inline SVG, MathML last. Reason: most icon use is `img` or CSS background, and a sanitized file is easier to check than inline markup. Not tested.

## The stages

Target files, steps, edge cases, tests and verification live in each stage's todo.

| Stage | Todo | State |
|---|---|---|
| 1. SVG files in `img` and CSS images, after a sanitising pass in core | [B18a](B18a-sanitise-svg-images.md) | ready |
| 2. Allowlisted inline SVG, with an SVG-aware verifier check | Later todo (B18b), not written | Waits for B18a |
| 3. MathML | Later todo (B18c), not written | Waits for stage 2 |

## Decided questions

1. Which option, and may real pages stay `partial` because of SVG until it ships? Option 4 (D65). Until stage 2 ships, a page with inline SVG stays `partial` through `foreign-content-dropped`.
2. May the engine write `image/svg+xml` with a sanitiser? Yes, in stage 1 (D65). The first step of B18a runs E2's SVG attacks against the unsanitised and the sanitised forms, so the research the question asked for happens before the build.

## Risks and open questions

- **The research needed before any build** is the first step of B18a: no experiment covers a sanitiser for SVG bytes yet.
- **The verifier cannot judge SVG bytes** inside a `data:` address; E8 left resource bytes uninspected. B18a relies on the sanitiser and does not change the verifier.
- **Stages 2 and 3** need their own decisions on the allowlists once B18a shows what the sanitiser keeps.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

# B18a: Sanitise SVG files so an `img` and a CSS image can embed them

| Field | Value |
|---|---|
| ID | `B18a` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.2, 5.7 and 9.2 (row 11 onward, SVG); decisions D28 and D65 |
| Depends on | B12a, B12b |
| ADRs | None |
| Branch | `feat/b18a-sanitise-svg-images` |
| PR title | `feat(core): sanitise SVG files so an img can embed them` |
| Size | M planned (about 300 lines of source, 500 of tests); expect L |
| PR | — |

## Goal

Add the first stage of [B18](B18-svg-and-mathml.md)'s staged path (D65, 2026-12-05): a sanitising pass in core that turns an SVG file into a smaller, inert SVG file, and the packer's acceptance of `image/svg+xml` for `img src` and for CSS images, for sanitised files only. Inline SVG and MathML stay dropped with `foreign-content-dropped`; later todos (B18b, B18c, not yet written) cover them.

## Context

- [B18](B18-svg-and-mathml.md): the options, and the owner's choice of the staged path (first `image/svg+xml` in `img` and CSS images after a sanitising pass in core, then allowlisted inline SVG, MathML last).
- [E2](../../research/capture-engine/hostile-round-trip.md): the SVG attacks that made requests or ran code (`svg-foreign-img`, `svg-integration`, `svg-style-in-html`, SVG `mask` and `cursor` with remote `url()`, `image`, `use` and `feImage` with remote addresses, `set` animation of `href`). The hostile cases are the test list of this todo.
- [E8](../../research/capture-engine/skeleton-verification.md): SVG bytes under an image type were inert in the engines tried. A file labelled `image/svg+xml` was not tested, which is why this todo sanitises before it embeds.
- D28 and [B9d](../done/B9d-browser-verifier.md): the verifier scans markup, and resource bytes are not inspected. A sanitised SVG inside a `data:` address is therefore judged once, here, by construction.
- [B12a](../done/B12a-media-type-and-hash-in-packer.md): the sniffer and the packer's hash; it adds no SVG signature and refuses SVG. This todo extends both.
- [B11a](../done/B11a-css-reference-rewriter.md): `rewriteCss`, which a `style` element or attribute inside an SVG would need. This stage drops them instead.
- `RESOURCE_SLOTS` in `packages/core/src/rules.ts`: `img src` takes `IMAGE_MEDIA_TYPES`.
- `tsconfig.base.json` sets `lib` to `es2024` only, so core has no DOM, no `URL` and no `DOMParser`. The pass is string and byte level.

## Scope

**In scope:** `sanitizeSvg` in core; its use in the packer for a resource whose sniffed type is SVG, in the slots `img src` and the CSS image slots B11b writes; the SVG signature in the sniffer; the loss codes; the hostile cases; a harness check that the sanitised file loads as an image in Chrome with no request and no script.

**Out of scope:** inline `svg` in markup and MathML (later todos of B18); SVG in `object`, `embed`, `iframe` or `use` of an outside file (dropped by policy); `style` and `script` inside the SVG (removed here); fonts inside an SVG; animation (removed).

## Target files

| File | Change |
|---|---|
| `packages/core/src/svg.ts` | (new) `sanitizeSvg(bytes: Uint8Array, limits?: SvgLimits): SvgResult`, a strict tokenizer and a serializer for an allowlist |
| `packages/core/src/rules.ts` | `SVG_ELEMENTS`, `SVG_ATTRIBUTES` (data, with the reason per entry) and the SVG type in the slots `img src` and the CSS image slots |
| `packages/core/src/sniff.ts` | (from B12a) an SVG rule: after an optional UTF-8 BOM, whitespace and an XML declaration, the text starts with `<svg` |
| `packages/core/src/stream.ts`, `pack.ts` | run `sanitizeSvg` on a resource of type SVG once it is spooled; replace the bytes, recompute `bytes` and `sha256`, report the outcome |
| `packages/core/src/report.ts`, `losses.ts` | add `svg-sanitised` (informational, `false`) and `svg-refused` (content, `true`) to `LOSS_CODES` and the table |
| `packages/core/test/svg.test.ts`, `packages/harness/test/svg-hostile.test.ts` | (new) |
| `packages/harness/fixtures/svg-image/` | (new) a page with an `img` of an SVG file, a CSS background SVG and an SVG with every removable part |
| `docs/agents/layout.md`, `packages/core/README.md` | document |

## Signatures

```ts
interface SvgLimits { bytes: number; elements: number; depth: number; attributes: number }
type SvgResult =
  | { ok: true; bytes: Uint8Array; removed: readonly string[] }
  | { ok: false; reason: 'not-svg' | 'doctype' | 'not-well-formed' | 'over-limit' | 'unsupported-encoding' }

sanitizeSvg(bytes: Uint8Array, limits?: SvgLimits): SvgResult
```

`removed` holds names and counts, such as `script (1), onload (2)`, never values. The defaults come from `RECORD_LIMITS` and the packer's `resourceBytes`.

## What it does (proposals)

- **Input.** UTF-8 only (a BOM is allowed). Any other `encoding` in the XML declaration is `unsupported-encoding`. A `DOCTYPE`, an entity declaration or a reference to a user entity is `doctype`: the file is refused, because entity expansion is a bomb and an external entity is a request.
- **Parse.** A small XML tokenizer, strict: every start tag has an end, names are plain (a prefix is allowed only for `xlink:href`, which is read as `href`), attribute values are quoted, and nesting is within the depth limit. Anything else is `not-well-formed`. No recovery: a file that a lenient parser would fix is refused.
- **Elements.** Only those in `SVG_ELEMENTS` are written: shapes (`svg`, `g`, `path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`), `text` and `tspan`, `defs`, `linearGradient`, `radialGradient`, `stop`, `clipPath`, `mask`, `pattern`, `symbol`, `title`, `desc`, and `use` with a fragment `href` only. An element outside the list is removed with its content, and a count goes into `removed`. These are removed always: `script`, `style`, `foreignObject`, `image`, `a`, `animate`, `animateMotion`, `animateTransform`, `set`, `feImage`, `filter` (until a filter list is justified), `font-face`, `cursor`, `view`, `switch`.
- **Attributes.** Only those in `SVG_ATTRIBUTES` are written, with a name that matches `[A-Za-z][A-Za-z0-9-]*`. Every `on*` attribute, `style`, `class`-based selectors (no sheet remains), `requiredExtensions`, `systemLanguage` and any `xml:*` attribute except `xml:space` are removed. `href` is kept only when it is a fragment (`#id`) on `use`, `linearGradient`, `radialGradient` and `pattern`; any other value removes the attribute.
- **References.** A presentation attribute (`fill`, `stroke`, `clip-path`, `mask`, `filter`, `marker-*`) that holds `url(` keeps it only when it is `url(#id)` with an id defined in the file; anything else becomes `none`. The check is exact: after removing all whitespace and comments, the value is `url(#` followed by `[A-Za-z0-9_-]` and `)`.
- **Text.** Character data is re-escaped (`&`, `<`, `>`), so the output has no CDATA, no comments, no processing instructions and no entity other than the five built in.
- **Output.** A new file written by the serializer, never the input with parts cut out: the root has `xmlns="http://www.w3.org/2000/svg"` and nothing else in the namespace line, and the declaration is `<?xml version="1.0" encoding="UTF-8"?>`.
- **In the packer.** The sanitised bytes replace the spooled bytes; the report holds the new `bytes` and `sha256`. `svg-sanitised` (informational) is noted once per resource that lost anything. A refusal reports `svg-refused` (`true`), the resource is `failed`, and the `img` is written as today for a refused image.

## Steps

- [ ] Research first, in a test file and the PR text, not a spike branch: run E2's SVG attacks and the cases below through Chrome as an `img` source and as a CSS background, unsanitised, and record which make a request or run code. Shrink or grow the allowlists from the result; keep every member with a reason.
- [ ] Write the tokenizer and the serializer under hostile input rules (non-string names, deep nesting, over-limit lengths, a file with a NUL byte).
- [ ] Add the SVG signature to the sniffer and the packer's second step; keep the spool order and the abort rules.
- [ ] Write the loss codes and their table rows; the typecheck forces the rows.
- [ ] Write the harness cases and the `svg-image` fixture; show in Chrome that the sanitised file draws and makes no request.
- [ ] Update docs.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A plain icon (`svg`, `path`, `fill`) | Bytes re-written equal in meaning; `ok: true`; no removal |
| `<script>` inside `svg`, and `onload="..."` on the root | Removed; named in `removed` |
| `<style>` with `@import url(http://x)` or a `background:url(...)` rule | The element is removed |
| `style="fill:url(http://x)"` and `fill="url(http://x)"` | The `style` attribute is removed; the `fill` becomes `none` |
| `<image href="http://x/a.png">`, `<use href="http://x/a.svg#a">`, `<feImage>` | Removed (`image`, `feImage`) or the `href` is removed (`use`) |
| `<use href="#a">` with `a` defined | Kept |
| `<animate attributeName="href" to="http://x">` and `<set>` | Removed |
| `<foreignObject><iframe src=...></foreignObject>` | The element and its content are removed |
| `<!DOCTYPE svg [<!ENTITY a "&b;">...]>` (a billion laughs) and an external entity | `doctype`; nothing is expanded |
| A `<![CDATA[` section with `</svg><script>` | Treated as text, re-escaped; no element is made |
| An XML comment or processing instruction with `-->` or `?>` in a value | Dropped; nothing leaks into the output |
| Names such as `xlink:href`, `xml:base`, `xmlns:evil`, `svg:script` | `xlink:href` read as `href`; the others removed or the file refused as the rules say |
| An element nested 600 deep, or 300,000 elements, or an attribute value of 10 MB | `over-limit` |
| UTF-16 with a BOM, or `encoding="ISO-8859-1"` | `unsupported-encoding` |
| A file that starts with `<html>` or is labelled SVG but holds a PNG | `not-svg` |
| An SVG labelled `image/png` | The bytes decide (B12a): sniffed as SVG, sanitised, embedded as `image/svg+xml`; an SVG in a `video poster` or a media slot is `media-type-refused` |
| Output opened as `image/svg+xml` in a top-level frame | Nothing runs and nothing loads (the output is also safe by itself, not only as an `img`) |
| A sanitised file in a `data:` address inside CSS `url()` | The B11a rewriter and the verifier accept it as a normal image |

## Acceptance criteria

Every E2 SVG attack that reaches an `img` or a CSS image leaves no request and runs no code once sanitised, in Chrome. The packer embeds a clean icon and reports `svg-sanitised` only when something was removed. A file with a `DOCTYPE` is refused with `svg-refused`. The report's `bytes` and `sha256` equal those of the embedded bytes. `make ci` passes.

## Tests

Core unit tests for each allowlist member, each removal and each refusal (at least 50 cases), and a random pass: generated trees and mutated bytes must give either `ok: false` or a file that the same function leaves unchanged on a second run (idempotent). Harness: E2's SVG attacks as `img` sources and CSS backgrounds through `pack` and Chrome, with the sinkholed network asserting no request. Planted fault: allow `style` and show the `style` row fail; allow a remote `use` and show its row fail.

## Verification

```sh
node --test packages/core/test/svg.test.ts packages/harness/test/svg-hostile.test.ts
make ci
```

## Docs to update

Plan sections 5.7 and 9.2 and the B18 todo; `docs/agents/layout.md`; `packages/core/README.md` (what a sanitised SVG keeps and removes).

## Risks and open questions

- **Fidelity.** Removing `filter`, `style` and `class` rules changes how many real icons look. The `svg-image` fixture and a count over the repository's test pages measure the loss; the PR reports it. A later stage may add a filter list.
- **A hand-written XML tokenizer is new security code.** The idempotence test and the random mutation test are the guard; the Opus reviews must read it as such.
- **Where the verifier looks.** The verifier does not inspect resource bytes (D28). This todo keeps it that way and relies on the sanitiser; if the owner wants a second line, it is a verifier todo.
- **Size.** If the diff passes 900 lines, split the tokenizer (with its tests) from the packer wiring.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

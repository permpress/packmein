# B9h: Drop presentation attributes that hold a `url(` on HTML elements

| Field | Value |
|---|---|
| ID | `B9h` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.7 and 9.2 (follow-up to row 9); decisions D27, D32 and D45 |
| Depends on | B9f |
| ADRs | None |
| Branch | `feat/b9h-drop-url-presentation-attributes` |
| PR title | `feat(core): drop presentation attributes with a url() on HTML elements` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Make the serializer drop a `fill`, `stroke`, `filter` or similar presentation attribute whose value holds `url(`, when it sits on an HTML element, and report a loss. The owner decided this on 2026-12-05 (D45), answering the question that the [B9f](../done/B9f-hostile-generated-trees.md) record left open (seed 11). Today the serializer keeps `fill="<svg><style>>url(é"` on a `ruby` element; Chrome ignores it, but the offline scan reads it as CSS and flags it, so the fuzz run excuses it. After this change the fuzz needs no excuse.

## Context

- [B9f Implementation Record](../done/B9f-hostile-generated-trees.md), the seed 11 finding, and `isStyledAttributeOnHtml` with `STYLED_ATTRIBUTE` in `packages/harness/test/hostile-fuzz.test.ts`.
- D32: a drop is a policy drop when the rule exists to keep the file safe or self-contained and a reader of the page would see no difference. D27: only a loss that drops content makes the file `partial`.
- The offline scan's strictness is the owner's (D28); this todo does not loosen it.

## Scope

**In scope:** the serializer rule in `packages/core` for the attribute names the fuzz excuse lists (`fill`, `stroke`, `filter`, `mask`, `clip-path`, `cursor`, `marker`, `marker-start`, `marker-mid`, `marker-end`, `color-profile`), on elements in the HTML namespace, when the value holds `url(` in any letter case, with CSS escapes decoded; the loss; the removal of the excuse from the B9f fuzz run; tests.

**Out of scope:** the same attributes on SVG elements ([B18](B18-svg-and-mathml.md) holds SVG; foreign elements stay dropped as today); the `style` attribute ([B11e](B11e-inline-style-attributes.md)); loosening the scan.

## Target files

| File | Change |
|---|---|
| `packages/core/src/serialize.ts` (and the attribute table it uses) | drop the attributes above on HTML elements when the value holds `url(` |
| `packages/core/src/report.ts`, `losses.ts` | no new code if the proposal below is accepted; otherwise the new code and its table row |
| `packages/harness/test/hostile-fuzz.test.ts` | remove `STYLED_ATTRIBUTE`, `isStyledAttributeOnHtml` and the filter argument to `assertInert`; update the comment above it |
| `packages/harness/test/hostile.test.ts` | a hostile row for the attribute |
| `packages/core/test/serialize.test.ts` | the cases below |
| `docs/plans/packmein-v1.md` | the table "Which code each place reports" gains a row; `docs/todos/done/B9f-hostile-generated-trees.md` gets a note that the excuse is gone |

## Which loss, and why (proposal)

Report `attribute-dropped-by-policy`, with the attribute name in `detail`, and keep the file `complete`. The reason is D32's test: a browser ignores these attributes on an HTML element, so a reader of the page sees no difference, and the rule exists to keep the file passing the offline scan, which is a safety check. A new code adds nothing the existing one lacks. If a reviewer holds that dropping them is content, the existing `attribute-dropped` (`partial`) is the alternative; the owner decides then. Only a value without `url(` stays kept.

## Steps

- [ ] Find where the serializer keeps these attributes today and add the rule beside the others that report `attribute-dropped-by-policy`.
- [ ] Add the table row to the plan's "Which code each place reports".
- [ ] Remove the excuse in `hostile-fuzz.test.ts`; run the 300-seed default and a 10,000-seed run (`HOSTILE_SEEDS=10000`) by hand and record the result.
- [ ] Add the unit and hostile cases below.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `<ruby fill="url(x)">` | Attribute dropped; `attribute-dropped-by-policy`; `complete` |
| `fill="<svg><style>>url(é"` on `ruby` (seed 11) | Dropped; the fuzz finds nothing and needs no excuse |
| `fill="URL(x)"`, `fill="u\72 l(x)"` | Dropped (case and escapes) |
| `FILL` or `Fill` spelling | HTML attribute names are lowercase after parsing; the record's name is as recorded, so test it |
| `fill="red"` on an HTML element | Kept as today |
| `filter="blur(2px)"` with no `url(` | Kept |
| The attribute on an HTML element inside a shadow root or an `iframe` document | Dropped the same way |
| The same attribute on an SVG element | Unchanged: SVG is dropped as foreign content today |
| Two such attributes on one element | One loss; the log keeps one per code, `detail` names both |
| A value with `url(` split by a comment or a NUL | Dropped if the decoded text holds `url(` |

## Acceptance criteria

No fuzz excuse remains, and the 300-seed run and the 10,000-seed run find nothing for these attributes. The plan table has the new row. `make ci` passes.

## Tests

At least 10 cases in core and 2 hostile rows. Planted fault: keep the attribute and show that the seed-11 page faults in the fuzz run without the excuse.

## Verification

```sh
pnpm -r run build
node --test packages/core/test/serialize.test.ts packages/harness/test/hostile-fuzz.test.ts
HOSTILE_SEEDS=10000 node --test packages/harness/test/hostile-fuzz.test.ts
make ci
```

Run `make ci` alone (`docs/agents/commands.md`).

## Docs to update

Plan section 5.7 and the "Which code each place reports" table; `packages/core/README.md`.

## Risks and open questions

- **A reader's page may use these attributes on an HTML element for a script's sake**, as data. Dropping them loses that data; the policy label says the page showed nothing. The owner chose the drop (D45).
- **The list of names** comes from the fuzz excuse; compare it with the scan's own list in `packages/harness/src/scan.ts` and use the union.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

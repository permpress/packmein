# B9i: Report a resource handle in a dropped presentation attribute as a policy drop

| Field | Value |
|---|---|
| ID | `B9i` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (follow-up to row 9; D86) |
| Depends on | B9h |
| ADRs | None |
| Branch | `fix/b9i-handle-policy-drop` |
| PR title | `fix(core): report a resource handle in a dropped presentation attribute as a policy drop` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Make a resource handle (`{ resource }`) that sits in an attribute B9h drops report `attribute-dropped-by-policy`, as a text value in the same place already does. Today `keptAttributeValue` in `packages/core/src/serialize.ts` sends every non-string value to `claimResourceAddress` before the B9h check, so the handle reports `reference-dropped`, which makes the file `partial`. On 2026-12-06 the owner chose 'Yes, same policy drop (Recommended)' (D86) for the question 'should the handle case be a policy drop too?'.

## Context

- [B9h](../done/B9h-drop-url-presentation-attributes-on-html.md) drops `fill`, `stroke`, `filter`, `mask`, `clip-path`, `cursor`, `marker`, `marker-start`, `marker-mid`, `marker-end` and `color-profile` on an HTML element when the value needs a CSS reading. Its tests have one resource-handle case, which records the current `reference-dropped` result.
- A browser ignores these attributes on an HTML element, so a reader of the page sees no difference. That is D32's test for a policy drop, and D85 keeps the rule.
- A handle never holds text, so the value test of B9h cannot run on it. The drop must follow from the name and the element alone, as D86 says: a handle in such an attribute is a loading reference by construction.
- The plan table "Which code each place reports" (section 5.7) has the B9h row; D86 adds the handle to it.

## Scope

**In scope:** the handle case in `keptAttributeValue`; no token claimed for the dropped handle; tests; the plan table, section 9.2 and the core README.

**Out of scope:** any other attribute that takes a handle (`src`, `href`, `srcset` and so on keep `reference-dropped`); presentation attributes on SVG and MathML elements (B18 owns them); the walker.

## Target files

| File | Change |
|---|---|
| `packages/core/src/serialize.ts` | before `claimResourceAddress`, a handle in a name of the B9h list on an HTML element notes `attribute-dropped-by-policy` and returns `undefined` |
| `packages/core/test/serialize.test.ts` | the cases below; the B9h handle case changes its expected code |
| `packages/harness/test/hostile.test.ts` | a handle row in the `attribute names` topic, if a topic can take one |
| `docs/plans/packmein-v1.md`, `packages/core/README.md` | the handle case, 9.2 row |

## Steps

- [ ] Share the name test with B9h: one predicate for "a presentation name on an HTML element", used by both the text path and the handle path, so the two lists cannot drift.
- [ ] In the handle branch, drop with `attribute-dropped-by-policy` when the predicate holds, before any token is claimed.
- [ ] Add the tests below; change the B9h handle test to expect the policy code and a `complete` status.
- [ ] Update the plan table, section 9.2 and the ready README; move this file to `done/` with a dated record in the last commit.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A handle in each of the eleven names of the B9h list, on an HTML element, one test per name | `attribute-dropped-by-policy`, no attribute written, file `complete` |
| The same names in upper case or with a trailing space | Same result as the text path gives today |
| A handle in `fill` inside a shadow root | Dropped with the policy code; the shadow tree is otherwise unchanged |
| A handle in `stroke` inside a same-origin frame document | Dropped with the policy code; the frame is otherwise unchanged |
| A handle in `fill` on an SVG element | Not changed by this todo: follows what B9h does for SVG today |
| A handle in `src` or `href` | Still `reference-dropped`, file `partial` |
| Two dropped handles on one element | Two policy notes with the names; no token claimed for either |
| A dropped handle followed by a kept handle in `src` | The kept one still gets its token; the tokens of the file stay in order |
| A handle with a hostile shape (a Proxy, a throwing getter, an object with no prototype) | Handled as the code handles it today; no new throw |
| A text value in the same attribute | Unchanged from B9h |

## Acceptance criteria

A handle in any attribute of the B9h list on an HTML element reports `attribute-dropped-by-policy`, takes no token, and leaves the file `complete`. Every other handle case reports what it did before. The hostile fuzz run still passes.

## Tests

One case per name of the B9h list for the plain handle, plus the rows of the edge-case table. The tests assert the loss code, the status and the absence of a token.

## Verification

```sh
pnpm --filter @packmein/core test
pnpm --filter @packmein/core build
node --test packages/harness/test/hostile.test.ts
make ci
```

## Docs to update

The plan table in section 5.7 (the B9h row names the handle, D86), the section 9.2 row for B9i, [the ready README](README.md), and the core README where it lists B9h's case.

## Risks and open questions

- **A handle on an element that is not HTML.** B9h limits the rule to HTML elements; this todo keeps that limit. Whether a handle on an SVG element should also drop belongs to B18.
- **The name list is written twice** unless the predicate is shared; the first step prevents that.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

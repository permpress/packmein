# B9k: Treat the presentation attributes on an iframe as policy drops, and test the status

> **Decided 2026-12-06 (D95, D96).** D95: the owner chose 'Yes, a small todo (Recommended)' for sending the iframe case to the policy code. D96: the owner chose 'Yes, add one (Recommended)' for a test that checks `complete` through `pack` for a policy-only loss list.

| Field | Value |
|---|---|
| ID | `B9k` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (follow-up to row 9; D95, D96) |
| Depends on | B9i |
| ADRs | None |
| Branch | `fix/b9k-iframe-presentation-policy` |
| PR title | `fix(core): report presentation attributes on an iframe as policy drops` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Make the eleven presentation names of B9h (`fill`, `stroke`, `filter`, `mask`, `clip-path`, `cursor`, `marker`, `marker-start`, `marker-mid`, `marker-end`, `color-profile`) on an `iframe` element report `attribute-dropped-by-policy`, as on every other HTML element, so the file stays `complete`. Add a test through `pack` that a file whose only loss is such a policy drop has the status `complete`, for an ordinary HTML element and for an `iframe`.

## Context

- [B9i](../done/B9i-handle-in-dropped-attribute-is-policy.md), Implementation Record, "Open": on an `iframe` element these names are not in `IFRAME_ATTRIBUTES`, so a handle or a `url(` text in `fill` there reports `attribute-dropped` (content), which makes the file `partial`. The same record says its tests check the loss list and not the report status.
- `packages/core/src/serialize.ts`, `writeFrame`: an attribute outside `IFRAME_ATTRIBUTES` goes to `lossCodeForDroppedFrameAttribute`. A browser ignores these names on an `iframe` too, so a reader sees no difference, which is D32's test for a policy drop.
- [B9h](../done/B9h-drop-url-presentation-attributes-on-html.md) and D85 fix the rule and the value test; D86 adds the handle. `isPresentationAttribute` in `rules.ts` is shared by both paths.
- D27: only content-dropping losses make a file `partial` (`LOSS_DROPS_CONTENT`); `attribute-dropped-by-policy` is `false`.

## Scope

**In scope:** the frame path of the serializer for the eleven names, with a handle value and a text value; the pack-level status test; the plan table, section 9.2, the core README and the ready README.

**Out of scope:** other `iframe` attributes that are neither allowed nor permissions (they stay content, D32); presentation attributes on SVG and MathML elements (B18); the value rule itself (B9h, D85).

## Target files

| File | Change |
|---|---|
| `packages/core/src/serialize.ts` | in `writeFrame`, a name for which `isPresentationAttribute` holds reports `attribute-dropped-by-policy` whatever its value (a handle or text), not `attribute-dropped` |
| `packages/core/test/serialize.test.ts` | the cases below |
| `packages/core/test/pack.test.ts` | the status tests: a policy-only list gives `complete` |
| `packages/core/README.md`, `docs/plans/packmein-v1.md` | the table row for `iframe` |

## Steps

- [ ] In `writeFrame`, check `isPresentationAttribute(attribute.name)` before `lossCodeForDroppedFrameAttribute`. The name alone decides on an `iframe`, because no value is ever kept there: a handle and a text value both report `attribute-dropped-by-policy`, and neither claims a token.
- [ ] Keep `IFRAME_ATTRIBUTES` unchanged, so the attribute is dropped as before and only the code changes.
- [ ] Add the serializer cases below and the pack-level status tests: `pack` of a page with `<div fill="url(#a)">` and of a page with `<iframe fill="url(#a)">` each returns `status: 'complete'`, with `attribute-dropped-by-policy` as the only loss.
- [ ] A planted fault: restore the old code for the `iframe` path; the status test for the `iframe` fails.
- [ ] Update the plan table, the core README, section 9.2 and the ready README; move the todo with an Implementation Record when done.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `<iframe fill={resource}>` (a handle) | `attribute-dropped-by-policy`; no token claimed |
| `<iframe fill="url(#a)">` and `<iframe stroke="javascript:x">` | `attribute-dropped-by-policy`; the frame is written and its child document is kept |
| All eleven names, one `iframe` each | One policy note per attribute; status `complete` |
| An upper-case name (`FILL`) or a name with a trailing space | Same result as the lower-case name, as in B9h and B9i; a name that is not a presentation name stays `attribute-dropped` |
| A malformed name (empty, with a colon or a NUL, a non-string name) | Not a presentation name: the existing refusal or `attribute-dropped` applies and nothing throws |
| `sandbox` and `srcdoc` on the same `iframe` | The page's own `srcdoc` still reports `attribute-dropped-by-policy` (D32); the written `sandbox` is the serializer's; a presentation attribute beside them changes neither |
| An `iframe` inside a shadow root | Same code as outside |
| An `iframe` with a presentation attribute and a content drop (an unknown attribute) | Both reported, each with its own code; the file is `partial` because of the content drop alone |
| A page whose only loss is a presentation policy drop on a `div` | `pack` status `complete` (D96) |
| A page whose only loss is a presentation policy drop on an `iframe` | `pack` status `complete` (D96) |

## Acceptance criteria

The iframe rows give `attribute-dropped-by-policy` and no `attribute-dropped`. The two pack-level cases return `complete`. The fuzz run of `hostile-fuzz.test.ts` still passes.

## Tests

At least 10 serializer cases and 2 pack-level cases. Planted fault as above.

## Verification

```sh
node --test packages/core/test/serialize.test.ts packages/core/test/pack.test.ts
make ci
```

## Docs to update

The plan table in section 5.7 ("Which code each place reports"), section 9.2, `packages/core/README.md` and [the ready README](README.md).

## Risks and open questions

- The injected bundle holds the serializer, so it is regenerated in its own commit, as B9i did.
- A page may use an `iframe` attribute whose name matches a presentation name for another purpose: none is known, and the names are the eleven that B9h already treats as ignored by HTML elements.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

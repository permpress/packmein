# B12f: List refused and empty resources in the report, and check the header hash format

> **Decided 2026-12-06 (D106, D107, D109).** D106: the owner chose 'Yes, list them (Recommended)', so a resource refused for its type and a resource of 0 bytes appear in `Report.resources`. D107: 'Drop them (Recommended)', so a blocked, failed or oversized resource keeps no header `bytes` or `sha256`, as B12a built it. D109: 'Yes, loud INVALID_INPUT (Recommended)', so a header `sha256` that is not 64 lowercase hexadecimal characters is `INVALID_INPUT`.

> **Decided 2026-12-07 (D136).** The owner chose 'Approve `refused` (Recommended)': `refused` is the new public `ResourceOutcome` value, and the name needs no further confirmation.

| Field | Value |
|---|---|
| ID | `B12f` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.4 and 9.2 (row 11 onward, resources); decisions D106, D107 and D109 |
| Depends on | B12a |
| ADRs | None |
| Branch | `feat/b12f-refused-resources-in-report` |
| PR title | `feat(core): list refused and empty resources in the report and check the header hash format` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Make `Report.resources` say what happened to every resource the page used. Today a loaded resource that the serializer refuses for its type (`media-type-refused`), and a resource of 0 bytes, never appear in the list, so an app cannot see that a file was read and turned away. After this todo each appears with an outcome and the `bytes` and `sha256` that the packer computed. A header `sha256` that is not 64 lowercase hexadecimal characters is refused loudly.

## Context

- [B12a](../done/B12a-media-type-and-hash-in-packer.md), Implementation Record: "A loaded resource refused for its type is not listed in the report". `reportedResources` in `packages/core/src/pack.ts` skips a loaded resource that is not embedded.
- B12a, `stream.ts`: a header `sha256` is compared in lower case with the computed value, and a difference fails the resource as `resource-unreadable`. A header value that is not a hash at all gets the same silent result, which hides a route's bug.
- `ReportResource` in `packages/core/src/report.ts` has `outcome`, `bytes`, `sha256` and `via`. The outcome type `ResourceOutcome` may need a value for a refused resource; see the open question.
- D107: the header values of a blocked, failed or oversized resource stay dropped. This todo changes nothing there.
- D27: only content-dropping losses make a file `partial`. A refused resource is already a loss (`media-type-refused`); listing it must not change `status`.

## Scope

**In scope:** list a loaded resource that is not embedded because of its type or its size of 0, with its outcome, computed `bytes` and `sha256`; refuse a header `sha256` that is not 64 lowercase hexadecimal characters with `INVALID_INPUT`; tests; the B12a record's open note.

**Out of scope:** the compatible-brand scan ([B12g](B12g-avif-and-heic-brand-sniffing.md)); header values of blocked, failed and oversized resources (D107); a faster hash (D110, the Workers step).

## Target files

| File | Change |
|---|---|
| `packages/core/src/pack.ts` | `reportedResources` lists a loaded, unembedded resource |
| `packages/core/src/stream.ts` | check the header hash format before the comparison |
| `packages/core/src/report.ts` | a `ResourceOutcome` for a resource refused for its type, if the existing values do not fit |
| `packages/core/test/pack-resources.test.ts` | cases below |
| `docs/todos/done/B12a-media-type-and-hash-in-packer.md` | a line in its record: listed by B12f |

## Steps

- [ ] Add the outcome `refused` (D136) for a refused resource to `ResourceOutcome` and to every place that lists the outcomes (type, plan 5.4, tests that enumerate them).
- [ ] In `reportedResources`, list a used resource whose record is `loaded` and which is not embedded, with the new outcome, `bytes` and `sha256` from the record.
- [ ] In `stream.ts`, refuse a header `sha256` that does not match `/^[0-9a-f]{64}$/` with `PackmeinError('INVALID_INPUT', ...)`. The message names the field and never repeats the value. Decide whether an upper-case hash, which B12a accepts, is now refused; D109 says lowercase, so refuse it and update B12a's test.
- [ ] Tests for the table below, on Node and Bun.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| SVG bytes labelled `image/png` on `img src` | Listed as refused; `bytes` and `sha256` equal the computed values; the loss `media-type-refused` stays; `status` is as before |
| A resource of 0 bytes | Listed as refused with `bytes: 0` and the SHA-256 of nothing |
| A refused resource that the page does not use | Not listed (only used handles are listed) |
| Header `sha256` of 63 characters, of 64 with a `g`, in upper case, or not text | `INVALID_INPUT`; the message does not echo the value |
| Header `sha256` correct and in lower case | Accepted, as before |
| A blocked, failed or oversized resource with header values | Listed without `bytes` or `sha256` (an oversized one with the counted `bytes`), as B12a built it |

## Acceptance criteria

Every used, loaded resource appears in `Report.resources`, embedded or refused. A malformed header hash stops the call with `INVALID_INPUT` and no part of the value in the message. B12a's tests pass with the changes noted.

## Tests

Core unit tests in `pack-resources.test.ts`, at least 8 cases including the table. Planted fault: skip the refused resources in `reportedResources` and show the new tests fail.

## Verification

```sh
node --test packages/core/test/pack-resources.test.ts
make ci
```

## Docs to update

Plan section 5.4 (the outcomes), the B12a record, `docs/agents/layout.md` only if a module changes.

## Risks and open questions

- **The outcome name.** Plan 5.4 lists the outcomes. A new value changes a public type. The owner approved `refused` (D136). No changeset until the owner says (D23).
- **Upper-case hashes.** B12a accepts them; D109 asks for lowercase. This todo follows D109.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

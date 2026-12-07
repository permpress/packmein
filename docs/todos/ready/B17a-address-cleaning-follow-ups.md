# B17a: Address cleaning follow-ups: more names, nested addresses, stream-fault messages and a base URL test

> **Decided 2026-12-07 (D176).** One small todo takes four open items of the [B17 record](../done/B17-source-address-cleaning.md). The owner chose the recommended option; the option label was not recorded. It extends D57.

| Field | Value |
|---|---|
| ID | `B17a` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.6 and 9.2 (row 11 onward, addresses); decisions D56, D57, D176 |
| Depends on | B17, C5a |
| ADRs | None |
| Branch | `fix/b17a-address-cleaning-follow-ups` |
| PR title | `fix(core): clean nested addresses, more token names and stream-fault messages` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Close four items that B17 left open. (1) Add `authenticity_token`, `csrfmiddlewaretoken`, `PHPSESSID` and `ASP.NET_SessionId` to `TOKEN_PARAMETERS`. (2) Remove tokens inside an address that sits in a query value (`?next=/cb?access_token=x`, a percent-encoded `redirect_uri`). (3) Clean raw resource handles in the error messages of stream faults. (4) Add a walker-level Chrome test with a real `<base href="https://user:pw@host/">` and a relative link (D56).

## Context

- `packages/core/src/rules.ts`: `TOKEN_PARAMETERS`, 27 names (D57). Names compare case-insensitively after percent-decoding; `phpsessid` and `asp_net_sessionid` follow that rule, because a `.` reads as `_`.
- `packages/core/src/address.ts`: `cleanAddress`, string-level, with no `URL` in core (`tsconfig.base.json` sets `lib` to `es2024`).
- `packages/core/src/stream.ts` and `skeleton.ts`: error messages that repeat a raw resource handle. A handle can be the resource's address, token included.
- B17 record, "Open": the four items here are its fourth, first, fifth and sixth. The password of an address that does not parse, the dot segment with a path parameter, and the app-level question stay open and are not this todo's.
- D56: a base URL with a user and a password reaches every relative link. B17's tests feed resolved links; none walks a page in Chrome.

## Scope

**In scope:** the four names; nested addresses in query values to a depth the todo sets; handle cleaning in the two files; one Chrome test; docs.

**Out of scope:** unparsable passwords; dot segments with path parameters; tracking parameters; fragments; whether an app cleans the host's own copy.

## Target files

| File | Change |
|---|---|
| `packages/core/src/rules.ts` | add the four names |
| `packages/core/src/address.ts` | for each query value that reads as an address (a path with `?`, or a percent-encoded one), clean it with the same function, to a depth of 2 |
| `packages/core/src/stream.ts`, `skeleton.ts` | pass a handle through `cleanAddress`, or name it by a number, in each error message |
| `packages/core/test/address.test.ts`, `stream.test.ts`, `skeleton.test.ts` | rows below |
| `packages/harness/test/hostile-cases.ts`, `hostile-run.ts` | a page with `<base href="https://user:pw@host/">` and a relative link |
| `docs/agents/layout.md`, `packages/core/README.md` | the longer list and the nesting rule |

## Steps

- [ ] Check the dependencies: `ls docs/todos/done/B17-*.md docs/todos/done/C5a-*.md`.
- [ ] Add the four names. Count the list in the README and the plan (it says 27; it becomes 31).
- [ ] Nested addresses: after removing listed names at the top level, look at each remaining value. If it, once percent-decoded, holds a `?` and a listed name, clean that part and write it back with the original encoding style. Stop at depth 2 so that a hostile value cannot grow work without bound.
- [ ] Add the loss detail: the names removed inside a nested value count with the others, and no value is repeated.
- [ ] Handles: find each message in `stream.ts` and `skeleton.ts` that interpolates a handle. Clean it, or replace it with the item's position. Prefer the position when the handle is not an address.
- [ ] Write the Chrome test: a page whose `<base href>` carries `user:pw@`, with `<a href="rel">`. Expected: the file and report hold no `user`, no `pw`, and `rel` resolves to a cleaned address.
- [ ] Update the docs.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `?authenticity_token=x`, `?csrfmiddlewaretoken=x`, `?PHPSESSID=x`, `?ASP.NET_SessionId=x`, `?ASP_NET_SessionId=x` | Each name removed, case-insensitive |
| `?next=/cb?access_token=x` | `?next=/cb`; the loss names `access_token` |
| `?redirect_uri=https%3A%2F%2Fa.example%2Fcb%3Faccess_token%3Dx` | The token removed; the encoding of the rest kept |
| Nesting 3 deep | Cleaned to depth 2; the third level is left as written and the README says so |
| A value that is not an address | Left as it is |
| A stream fault whose handle holds a token | The message holds no token |
| A relative link under a base with `user:pw@` | The file and the report hold neither |

## Acceptance criteria

All rows pass. The report names parameter names and counts, never values. `make check` and `make test` pass.

## Tests

At least 12 rows in `address.test.ts` (4 names, 3 nested, 2 depth, 3 not-address), 2 in the stream and skeleton tests, and one Chrome case. Planted fault: skip the nested pass; the nested rows fail.

## Verification

```sh
pnpm --filter @packmein/core exec node --test test/address.test.ts
pnpm --filter @packmein/harness exec node --test test/hostile-topics-3.test.ts
make check
make test
```

## Docs to update

`packages/core/README.md`; `docs/agents/layout.md`; plan section 5.6 and 9.2 (the list holds 31 names); the B17 record's "Open" lines point here.

## Risks and open questions

- Percent-decoding twice can turn a harmless value into an address. Decode once per level and compare, never write a decoded value back.
- A longer list removes a parameter that some site needs. `PHPSESSID` and `ASP.NET_SessionId` are session names, which fits D57's rule of removing credentials.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

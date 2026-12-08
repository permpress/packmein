# C8e: Refuse whole metadata ranges, not only exact addresses

> **Decided 2026-12-08 (D178).** The owner answered the C8d question about the metadata list: it widens from exact addresses to ranges, in every mode. The option label was not recorded. This extends D47. D124 stands as written (D177), so the proxy's refusal signal needs no change.

| Field | Value |
|---|---|
| ID | `C8e` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.4 and 9.2 (Egress, follow-up); decisions D47, D177, D178 |
| Depends on | C8b, C8d |
| ADRs | None |
| Branch | `fix/c8e-metadata-address-ranges` |
| PR title | `fix(node): refuse whole cloud metadata ranges in every mode` |
| Size | S (under 200 changed lines) |
| PR | — |

## Goal

Make `classifyAddress` return `metadata` for every address in `169.254.0.0/16`, `fd00:ec2::/32`, `fd20:ce::/32` and `fd00:c1::/32`, and keep the exact addresses the table names today (`100.100.100.200`, `168.63.129.16` and the rest). A metadata address stays refused with `allowPrivateNetwork: true` (D47), and now so does the rest of each range.

## Context

- `packages/node/src/egress/addresses.ts`: `METADATA_IPV4` and `METADATA_IPV6` hold exact addresses and are matched by `sameBytes`. `169.254.0.0/16` is a `local` range today (line 134), so an address in it other than the listed ones is allowed when `allowPrivateNetwork` is on.
- The [C8b record](../done/C8b-egress-proxy.md) names the cloud ranges and the exact addresses; the [C8d record](../done/C8d-egress-proxy-and-launcher.md), open question 3, asked whether the list should cover whole ranges.
- D47: metadata addresses are refused even with `allowPrivateNetwork`, as a rule of their own. `policyAllows` already refuses the class `metadata`, so only the table changes.
- [H1](H1-real-page-runner.md) proposes its own `public-proxy.ts` with an `isPublicAddress`. H1 should import `isPublicAddress` from `@packmein/node` instead, so the wider table reaches the real-page runner. This todo does not rewrite H1; it adds one line to H1's risks so the author sees the change.

## Scope

**In scope:** the range table for metadata; the same rule for an address wrapped in a mapped, NAT64 or 6to4 form (the existing wrapping code already classifies the inner IPv4); tests in the node package and the harness; the README paragraph; the note in H1.

**Out of scope:** a whole `100.100.0.0/16` or any other range the owner did not name; the other open questions of C8d (defaults, log flooding, `close()`, WebTransport, the supplied-Chrome path); H1's own rewrite.

## Target files

| File | Change |
|---|---|
| `packages/node/src/egress/addresses.ts` | add a metadata range list (`169.254.0.0/16`, `fd00:ec2::/32`, `fd20:ce::/32`, `fd00:c1::/32`) checked before the other ranges; keep the exact lists for addresses outside those ranges (`100.100.100.200`, `168.63.129.16`) |
| `packages/node/test/egress-addresses.test.ts` | rows below |
| `packages/node/test/egress-resolve.test.ts`, `egress-proxy.test.ts` | a range member other than the listed ones is refused with `allowPrivateNetwork: true`, with class `metadata` |
| `packages/harness/test/egress-launch.test.ts` | one more host per range in the Chrome case that already tries three metadata hosts |
| `packages/node/README.md` | the metadata paragraph names the ranges |
| `docs/todos/ready/H1-real-page-runner.md` | a line in Risks: import `isPublicAddress` from `@packmein/node` |

## Steps

- [ ] Check the dependencies: `ls docs/todos/done/C8b-*.md docs/todos/done/C8d-*.md`.
- [ ] In `addresses.ts`, write the four ranges with `parseRange` and class `metadata`. Check them before `IPV4_RANGES` and `IPV6_RANGES`, so `169.254.0.0/16` no longer reaches the `local` row. Keep the exact lists for the addresses that no named range holds.
- [ ] Remove from the exact lists every address that a range now holds, or keep them with a comment; choose one and say so in the commit message.
- [ ] Update the comment above the lists: the rule is "ranges and exact addresses".
- [ ] Add the test rows and the Chrome hosts.
- [ ] Update `packages/node/README.md` and add the line to H1.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `169.254.0.1`, `169.254.255.254`, `169.254.1.1` | `metadata`, also with `allowPrivateNetwork: true` |
| `169.254.169.254` and the other listed exact addresses | Still `metadata` |
| `169.253.255.255`, `169.255.0.0` | Not `metadata` (the neighbours of the range keep their old class) |
| `fd00:ec2::1`, `fd00:ec2:ffff::1`, `fd20:ce::1`, `fd00:c1::1` | `metadata` |
| `fd00:ec3::1`, `fd00:c2::1` | Not `metadata`; `fd00::/8` stays `local` |
| `::ffff:169.254.1.1`, `64:ff9b::169.254.1.1`, `2002:a9fe:0101::` | `metadata`, like the inner address |
| `100.100.100.200`, `168.63.129.16` | Still `metadata` |
| `allowPrivateNetwork: true` and `169.254.7.7` through the proxy | Refused; the log row has class `metadata` |

## Acceptance criteria

All rows pass on Node and Bun. No address outside the four ranges and the exact list changes class. `make check` and `make test` pass.

## Tests

At least 14 rows in `egress-addresses.test.ts` (the table above, one input per line of each row, the neighbours included), 2 in the resolver and proxy tests, and the Chrome hosts. Planted fault: take `169.254.0.0/16` out of the metadata ranges; the range rows fail.

## Verification

```sh
pnpm --filter @packmein/node exec node --test test/egress-addresses.test.ts test/egress-resolve.test.ts test/egress-proxy.test.ts
pnpm --filter @packmein/harness exec node --test test/egress-launch.test.ts
make check
make test
```

## Docs to update

`packages/node/README.md`; the plan's row for this todo; the C8b and C8d records, whose open lines point here.

## Risks and open questions

- A private network that uses `169.254.0.0/16` for its own link-local services loses access to them with `allowPrivateNetwork: true`. The owner chose this (D178); the README says so.
- The owner named three IPv6 ranges and `169.254.0.0/16`. Other clouds' ranges (a whole `100.100.0.0/16`, for example) stay as exact addresses until the owner names them.
- The `/32` prefixes are the owner's. As of December 2026 the cloud documents give single addresses; the wider prefix is a safety margin, not a documented range.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

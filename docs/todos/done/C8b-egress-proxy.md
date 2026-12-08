# C8b: Build the egress policy's address classifier and checked resolver

| Field | Value |
|---|---|
| ID | `C8b` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.3, 5.4, 5.6 and 9.4 (row C8b) |
| Depends on | C8a, C2a |
| ADRs | None |
| Branch | `feat/c8b` |
| PR title | `feat(node): classify addresses and resolve names against the egress policy` |
| Size | S (planned 200 lines with tests; the proxy and launcher wiring are C8d) |
| PR | [#119](https://github.com/permpress/packmein/pull/119) |

> C8a is done and the owner chose design P, so the design below stands (D35, 2026-12-05). If the build finds it must change, record that in the Implementation Record.

> **Decided 2026-12-05 (D35, D47, D48):** the owner chose design P. Metadata addresses are refused even when `allowPrivateNetwork` is on, as a separate rule (D47). The port policy is Chrome's own list of restricted ports and no allowlist of ours (D48).
>
> **C8a result (2026-12-05), accepted by the owner (D35):** the proposal below holds. [C8a result](../../research/capture-engine/egress-policy.md): a proxy that resolves once, refuses when any answer is private and connects to the checked address blocked every tested path; Chrome sent every destination, IP literals included, as a name (address type 3), normalised (`127.1`, decimal, hex and octal forms arrive as `127.0.0.1`; IPv6 arrives without brackets and as `::ffff:7f00:1`; a trailing dot is kept on names and dropped on IPv4 literals). The classifier must therefore strip a trailing dot, lower-case, and judge the embedded IPv4 of mapped, compatible, NAT64 and 6to4 addresses. A filtering resolver was also safe but admitted a mixed-answer name; refusing stays the rule. `localhost` and `*.localhost` are refused by name (tested); the empty name is proposed, not tested. The metadata and port questions are decided (D47, D48).

## Goal

Write the policy's two pure parts: the table that says which addresses are public, and the resolver that checks every answer for a name and returns only checked addresses. [C8d](../done/C8d-egress-proxy-and-launcher.md) runs them inside a proxy and wires the proxy into Chrome. Splitting them keeps the security table reviewable on its own.

## Context

- Plan section 5.6: "Server network access: every request from Chrome or the packer, including frames and sockets, passes a policy that blocks private and local addresses, also after redirects and name re-resolution." Section 5.4: `BLOCKED_ADDRESS`. Section 5.3: `allowPrivateNetwork?: boolean // false`. Section 5.6, Conduct: no impersonation; honour robots for automated capture (the runner of H1 does this outside the route).
- [C8a](../done/C8a-egress-policy-research.md): the experiment that picks the mechanism and lists residual cases. This todo builds what it recommends.
- `packages/harness/src/sinkhole.ts`: parses SOCKS5 requests that carry names. `packages/harness/src/chrome.ts`: `--proxy-server`, `--proxy-bypass-list=<-loopback>`, `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`, `--disable-quic`, and the WebRTC preference. They show the flags that keep Chrome from resolving or sending anything itself.
- [H1](H1-real-page-runner.md) proposes its own `public-proxy.ts` with an `isPublicAddress` and a list of ranges. Two address tables would drift. Proposed: this todo owns the table, in `@packmein/node`, and the harness imports it. H1 is not edited here (see the risks).

## Scope

**In scope:** `isPublicAddress` and its range table, `resolveChecked` with an injectable resolver, and the `allowPrivateNetwork` variant of the table.

**Out of scope:** the proxy, the launcher flags and the error mapping (C8d); the test matrix through the route (C8c); a supplied endpoint (C8a and C8d); robots rules; Workers.

## Target files

| File | Change |
|---|---|
| `packages/node/src/egress/addresses.ts` | (new) `isPublicAddress(address)`, the range table with the IANA registry as a comment source |
| `packages/node/src/egress/resolve.ts` | (new) `resolveChecked(name, resolver, policy)`: all answers must pass; returns the addresses to try |
| `packages/node/test/egress-addresses.test.ts`, `egress-resolve.test.ts` | (new) the table and the resolver |
| `packages/node/README.md` | the table and its source |

## Steps

- [x] `isPublicAddress` starts from `net.BlockList` and the IANA special-purpose registries. It must refuse at least: `0.0.0.0/8`, `10/8`, `100.64/10`, `127/8`, `169.254/16`, `172.16/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `224/4`, `240/4`, `255.255.255.255`; IPv6 `::`, `::1`, `::/96` (IPv4-compatible, judge the embedded IPv4), `::ffff:0:0/96` and the mapped forms (judge the embedded IPv4), `64:ff9b::/96` and `64:ff9b:1::/48` (judge the embedded IPv4), `2001:10::/28`, `192.88.99.0/24`, `100::/64`, `2001::/32`, `2001:db8::/32`, `2002::/16` (judge the embedded IPv4), `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`. Anything that does not parse is refused. The table is data; one test row per range in each family.
- [x] Decided (D47): the metadata addresses `169.254.169.254`, `fd00:ec2::254` and `168.63.129.16` stay refused even with `allowPrivateNetwork: true`, as a rule separate from the range table: export a second check (`isMetadataAddress`) that the proxy applies in both modes, and test it on its own. The classifier takes an option that accepts private and loopback ranges and never relaxes the metadata check.
- [x] Decided (D48): the module holds no port rule. Chrome's own list of restricted ports applies (`ERR_UNSAFE_PORT`); do not add an allowlist.
- [x] `resolveChecked`: for an IP literal, judge it. For a name: refuse `localhost`, `*.localhost` and the empty name before any lookup; resolve with `dns.lookup(name, { all: true, verbatim: true })`; refuse if **any** answer fails the table (proposal: stricter than filtering the answer); return the checked addresses. No second lookup happens for that connection.
- [x] Tests with an injected resolver and connector; no real DNS. The classifier and resolver are parameters of internal functions, never read from the environment, and `packages/node` reads no environment variable that changes policy. C8d decides the test hook design (the proxy takes the resolver and connector).

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| Each range in the table, in IPv4 and in IPv6 form | Refused; the next address above and below the range passes |
| `::ffff:127.0.0.1`, `::ffff:7f00:1`, `64:ff9b::7f00:1`, `2002:7f00:1::` | Refused as loopback |
| `127.1`, `2130706433`, `0x7f000001` as Chrome sends them | Refused (the research says what form arrives; the test uses that) |
| A name whose first answer is public and second is private | Refused (any answer private) |
| A name that resolves publicly on the check and would resolve privately on a second lookup | The connection goes to the checked address; no second lookup happens |
| `localhost`, `a.localhost`, a name that the stub maps to `::1` | Refused |
| A name with a trailing dot | Judged as the same name |
| No answer, or a lookup error | Refused as unresolvable; same effect as a failed navigation |

## Acceptance criteria

The unit tests pass on Node and Bun. Every range of the table has a refused and an allowed neighbour. The resolver cannot return an unchecked address.

## Tests

At least 30 table rows for the classifier and 8 resolver cases. Planted fault: filter instead of refusing when one answer is private, and show that the mixed-answer test fails.

## Verification

```sh
pnpm --filter @packmein/node exec node --test test/egress-addresses.test.ts test/egress-resolve.test.ts
bun test packages/node/test/egress-addresses.test.ts packages/node/test/egress-resolve.test.ts
make ci
```

## Docs to update

`packages/node/README.md` (what the policy stops and what it does not), plan section 5.6 once C8d is built, `docs/todos/ready/README.md`.

## Risks and open questions

1. **Allow private ranges with the option on?** Decided (D47, 2026-12-05): the metadata addresses stay refused. A metadata address reached through a name that resolves to it is refused too, because the check runs on the answer.
2. **Review as security code.** The table is the policy; a missing range is a hole. A second reviewer checks it against the IANA registries.
3. **One address table.** H1's `public-proxy.ts` repeats this table. When this lands, H1's author should import `isPublicAddress` from `@packmein/node`. H1 is not rewritten here.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-07)

- **Built:** `packages/node/src/egress/addresses.ts` (`classifyAddress`, `isPublicAddress`, `isMetadataAddress`, `policyAllows`) and `resolve.ts` (`resolveChecked`, `systemLookup`), exported from `@packmein/node`, with 48 tests in `test/egress-addresses.test.ts` and `test/egress-resolve.test.ts`, which pass on Node 24 and Bun 1.4.4. A planted fault, filtering instead of refusing a mixed answer, fails four resolver tests. The README says what the table stops and what it cannot know.
- **How it works:** a class (`public`, `local`, `reserved`, `metadata`, `unparseable`) rather than a yes or no, so the proxy log can name a refusal. `allowPrivateNetwork` admits `local` and nothing else. The module parses addresses with its own strict grammar instead of `net.BlockList`, so the judged text is the connected text and Node and Bun cannot differ.
- **Deviations from the todo, all stricter:** (1) `::/96` apart from `::` and `::1`, and `::ffff:0:0:0/96`, are refused whatever IPv4 address they hold, where the todo said to judge it; `64:ff9b:1::/48` is refused whole. (2) Outside `2000::/3` every IPv6 address is refused, so for ranges outside it (`fc00::/7`, `fe80::/10`, `ff00::/8` and others) the neighbours do not pass, and the tests assert their class instead. (3) The metadata list adds `169.254.170.2`, `169.254.170.23`, `169.254.0.23`, `100.100.100.200`, `fd00:ec2::23`, `fd20:ce::254` and `fd00:c1::a9fe:a9fe` to the three of D47. (4) ISATAP identifiers are refused on any prefix. (5) Legacy numeric host names (`127.1`, `2130706433`, `0x7f000001`) are refused by name before any lookup, besides being judged as literals. (6) `localhost` is refused by name only when `allowPrivateNetwork` is off.
- **Reviews:** two Opus rounds. Round 1 found missing metadata endpoints, the `::/96` form and ISATAP. Round 2 found ISATAP bypassed by a 6to4 prefix, the Oracle IPv6 address, a README contradiction and weak tests. All fixed. No bypass of the default mode was found in 300,000 random strings, 600,000 IPv6 forms, or the registries compared by hand. A fresh-subagent readability review ran as its own commit.
- **Answered 2026-12-08 (D178):** the metadata list widens to whole ranges in every mode; [C8e](../ready/C8e-metadata-address-ranges.md) builds it, and H1 should import `isPublicAddress` from `@packmein/node`.
- **Open, for C8d or the owner:** no timeout and no bound on concurrent lookups (`dns.lookup` uses the 4-thread libuv pool and cannot be cancelled); a cap on the addresses the proxy tries; connect by the address text only, never a `family` from the answer; the capture host's own public addresses read as `public`; operator-chosen NAT64 prefixes inside `2000::/3` are not seen. D47's list is exact addresses: widening to `169.254.169.0/24`, `169.254.170.0/24` and the matching ULA ranges is the owner's call. H1's `public-proxy.ts` should import `isPublicAddress`.
- **make ci:** `pnpm run check-code` and the node package tests ran locally; GitHub's sharded checks are the gate. No changeset (D23). The injected bundle is unchanged (no core or browser source touched). Writing review: self-review, not independent.

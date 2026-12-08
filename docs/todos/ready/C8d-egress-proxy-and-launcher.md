# C8d: Run the egress policy as a resolving proxy and wire it into the launcher

> **Decided 2026-12-06 (D124).** The owner chose 'Yes, map to blocked (Recommended)': a request that the egress proxy refuses is `blocked`. This is a requirement of this todo, from C6a's open item: the proxy's refusal signal maps to `blocked`, and a test shows it.

| Field | Value |
|---|---|
| ID | `C8d` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.3, 5.4, 5.6 and 9.4 (row C8d) |
| Depends on | C8b, C3 |
| ADRs | None |
| Branch | `feat/c8d-egress-proxy` |
| PR title | `feat(node): block private and local addresses for every request Chrome makes` |
| Size | M (planned 380 lines with tests: 300 for the proxy and 80 for the harness launcher, D93) |
| PR | — |

> **Decided 2026-12-06 (D87, D88, D93).** D93: the owner chose 'Yes, in C8d (Recommended)': `harness/src/chrome.ts` calls `launchChrome` of `@packmein/node`, so one code path starts Chrome; the harness keeps its sinkhole and proxy flags through launcher options. D87: the owner chose 'Keep it on (Recommended)': the launcher adds no `IsolateSandboxedIframes` switch, and the harness stops adding it. D88: the owner chose 'Proxy covers it, tree ignores them (Recommended)': a popup or a shared worker is not attached by the tree, and the proxy refuses private addresses whatever opens the connection.

> C8a is done and the owner chose design P, so the design below stands (D35, 2026-12-05). If the build finds it must change, record that in the Implementation Record.

> **Decided 2026-12-05 (D35, D36, D47, D48, D52):** build design P (D35). A supplied Chrome is captured only through a per-context proxy that it can reach, with a WebRTC fix that the caller controls; otherwise `allowPrivateNetwork: false` is `UNSUPPORTED_OPTION` (D36, built in C2b). Metadata addresses stay refused with `allowPrivateNetwork` on, so the proxy runs in both modes (D47). The port policy is Chrome's own list (D48). The owner accepted that, with the option on, the proxy is an open relay into the private network for local processes, provided it listens on loopback only and the docs say so (D52).
>
> **C8a result (2026-12-05), accepted by the owner (D35):** build design P as proposed. [C8a result](../../research/capture-engine/egress-policy.md): with the launcher flags and the WebRTC preference (`disable_non_proxied_udp`) none of 42 network cases reached a private stand-in. Do not use `Fetch` interception as the enforcing line. a refused tunnel gives `net::ERR_SOCKS_CONNECTION_FAILED` (reply codes 2 and 4 alike; a document load may also report `ERR_ABORTED`), up to six refusals were logged for one case, and raises no event for WebSocket, TURN over TCP or `Network.loadNetworkResource`, so `blockedFrom` must map `BLOCKED_ADDRESS` from the navigation error plus the proxy's refusal log, not from `loadingFailed` text, and must match the proxy's own refusal log (name, port, time). The driver must also refuse non-http(s) start addresses: `Page.navigate` loaded `chrome://` and `file:` in every design. Chrome rejects SOCKS5 credentials (`ERR_NO_SUPPORTED_PROXIES`); an HTTP proxy with Basic auth works if a CDP session answers the 407 once, and, of the options tested, only that closes the proxy to other local processes. A supplied endpoint: a per-context proxy (`Target.createBrowserContext` with `proxyServer`) covered everything but WebRTC UDP; the owner allowed it with a WebRTC fix that the caller controls (D36).

## Goal

Make the plan's network rule true for a Chrome that packmein starts. Every request, from every frame, worker and socket, passes the policy of [C8b](../ongoing/C8b-egress-proxy.md), also after redirects and name re-resolution. `allowPrivateNetwork: true` turns the blocking off. A refused top-level navigation is the error `BLOCKED_ADDRESS`. This todo is the proxy, the launcher flags and the error mapping.

## Context

- Plan section 5.6: "Server network access: every request from Chrome or the packer, including frames and sockets, passes a policy that blocks private and local addresses, also after redirects and name re-resolution." Section 5.4: `BLOCKED_ADDRESS`. Section 5.3: `allowPrivateNetwork?: boolean // false`. Section 5.6, Conduct: no impersonation; honour robots for automated capture (the runner of H1 does this outside the route).
- [C8a](../done/C8a-egress-policy-research.md): the experiment that picks the mechanism and lists residual cases. This todo builds what it recommends. [C8b](../ongoing/C8b-egress-proxy.md) holds the address table and the resolver.
- `packages/harness/src/sinkhole.ts`: parses SOCKS5 requests that carry names. `packages/harness/src/chrome.ts`: `--proxy-server`, `--proxy-bypass-list=<-loopback>`, `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`, `--disable-quic`, and the WebRTC preference. They show the flags that keep Chrome from resolving or sending anything itself.
- [H1](H1-real-page-runner.md) proposes its own `public-proxy.ts` with an `isPublicAddress` and a list of ranges. Two address tables would drift. 

## Scope

**In scope:** the harness launcher calling `launchChrome` (D93); the popup and shared-worker cases (D88); `startEgressProxy` (SOCKS5, proposed) with the injectable resolver and connector of C8b; one proxy per capture on a random loopback port; the launcher flags; recording each refusal; the mapping from a refused navigation to `BLOCKED_ADDRESS` and from a refused subresource to a `blocked` resource; `allowPrivateNetwork`.

**Out of scope:** the egress test matrix through the whole route (C8c); a supplied endpoint (C8a says whether a per-context proxy can serve it; this todo builds only what C8a recommends and makes the endpoint route say `UNSUPPORTED_OPTION` for `allowPrivateNetwork: false` if the policy cannot apply there); robots rules; Workers.

## Target files

| File | Change |
|---|---|
| `packages/node/src/egress/socks.ts` | (new) request parsing for the proxy (CONNECT by name only) |
| `packages/node/src/egress/proxy.ts` | (new) `startEgressProxy(options)` returning `{ port, refused(), close() }` |
| `packages/node/src/launch.ts` | add the proxy flags and `--host-resolver-rules`; start and stop the proxy with the browser; take the proxy switches as options, so that the harness can pass its sinkhole's (D93) |
| `packages/harness/src/chrome.ts` | `withIsolatedChrome` starts Chrome through `launchChrome` and keeps its sinkhole, its proxy flags and its clean-up through the options (D93); its `isolateSandboxedIframes` option and its default of off go (D87) |
| `packages/harness/test/egress-targets.test.ts` | (new) a popup and a shared worker that ask for a private address are refused by the proxy (D88) |
| `packages/core/src/report.ts`, `losses.ts`, `index.ts` | the code `private-network-allowed`, classified `false` (informational) |
| `packages/core/test/report.test.ts` | the classification test |
| `packages/node/src/egress/map-errors.ts` | (new) `blockedFrom(refused, navigationError)` |
| `packages/node/test/egress-proxy.test.ts`, `egress-errors.test.ts` | (new) the proxy and the error mapping |
| `docs/agents/layout.md`, `packages/node/README.md` | the policy and its limits |

## Steps

- [ ] `startEgressProxy`: listen on `127.0.0.1` port 0; accept SOCKS5 with no authentication; only the CONNECT command; only destinations given as names (Chrome sends literals as names too); resolve, judge, connect to the first checked address that connects (in order), then pipe. A refusal answers "not allowed by ruleset" or "host unreachable" and records `{ name, port, reason, at }`. Bind, UDP associate and every other command are refused.
- [ ] Ports (D48): no port policy of ours; Chrome's own restricted-port list applies (`ERR_UNSAFE_PORT`). The proxy adds no port allowlist.
- [ ] Launch flags: `--proxy-server=socks5://127.0.0.1:<port>`, `--proxy-bypass-list=<-loopback>`, `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`, `--disable-quic`, and the WebRTC preference of C2a. Whether more are needed (DNS-over-HTTPS off, prefetch off) comes from C8a.
- [ ] The proxy has no credentials, so any local process can use it while a capture runs. With the policy on it refuses private addresses like any client, so it cannot lead into the private network; it can fetch public pages for a local process (documented, not fixed; C8a records whether Chrome supports an authenticated proxy). With `allowPrivateNetwork: true` the proxy still runs, because the owner decided that metadata addresses stay refused (D47). It then allows private and loopback ranges and refuses only the metadata list, so it is an open relay into the private network for any local process while a capture runs. Decided (D52, 2026-12-05): accept and document it; the todo documents this, binds the proxy to `127.0.0.1` and closes it with the browser.
- [ ] Proxy refusal is `blocked` (D124, owner-approved): the signal that Chrome gives for a request that the proxy refused (the SOCKS5 failure that the proxy answers with) maps to the outcome `blocked` in C6a's byte fetcher, which today knows only a `blockedReason` or `ERR_BLOCKED_BY_*`. Test it with a refused subresource.
- [ ] `blockedFrom`: given the refused list and a navigation or request failure, say whether the failure is a policy refusal: same host and port, within the request's time window. A top-level navigation that fails this way throws `PackmeinError('BLOCKED_ADDRESS', ...)`; the message names the host and the range class (`private`, `loopback`, `link-local`, `metadata`), not the full URL.
- [ ] `allowPrivateNetwork: true`: the classifier accepts private and loopback ranges (not the always-refused ones in C8b), and the report adds the loss `private-network-allowed` (informational, classified `false`), so a saved file's report shows the policy was off.
- [ ] The harness launcher (D93): replace the spawn in `packages/harness/src/chrome.ts` with `launchChrome`. The launcher options carry what the harness needs and the product does not: its sinkhole's `--proxy-server`, `--proxy-bypass-list` and `--host-resolver-rules`, and its temporary root. The shared switches (own-traffic features, QUIC, preferences) then exist once. A switch only the harness wants stays in the harness and goes through the options; the options accept no switch that turns off the sandbox or a safety feature of the product. Every earlier harness test passes unchanged except those that relied on `IsolateSandboxedIframes` being off (next step).
- [ ] `IsolateSandboxedIframes` (D87): the launcher never adds it to the disabled features. Tests that read a sandboxed frame's requests on the page's session (the C1b test with isolation off, E3's cases) now read them on the frame's own session, or they pass the feature name through the options as a test-only disabled feature, said so in the test's comment. The README of `@packmein/cdp` states that the product runs with it on.
- [ ] Popups and shared workers (D88): keep `a popup and a shared worker are not attached through the page` in `cdp-targets.test.ts`; it fails when Chrome 158 or later starts to attach them, and the failure message says that C8d's reasoning needs a second look. Add a proxy-level test: a popup and a shared worker request a private address (the sinkhole's stand-in), and the proxy's refusal log names it. The tree is not changed.
- [ ] Tests with an injected resolver and connector; no real DNS. The classifier, resolver and connector are parameters of an internal function, never read from the environment, and `packages/node` reads no environment variable that changes policy. C8d decides the test hook design, not C8c.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A refused top-level navigation | `BLOCKED_ADDRESS`, message with host and range class only |
| A refused subresource | The resource is `blocked`; the capture goes on |
| A SOCKS5 BIND, UDP ASSOCIATE, or an IPv4 or IPv6 address type (Chrome sends literals as names) | Refused; the proxy keeps serving |
| 1,000 connections at once | Proxy stays up; each decision is independent |
| The proxy is asked for port 0 | Refused |
| `allowPrivateNetwork: true` and a loopback fixture | The proxy runs with only the metadata list refused; the fixture loads; the loss `private-network-allowed` is in the report |
| `allowPrivateNetwork: true` and `169.254.169.254`, `fd00:ec2::254` or `168.63.129.16` | Refused (D47); a navigation to it is `BLOCKED_ADDRESS` with range class `metadata` |
| A port that Chrome restricts, such as 25 | Chrome's `ERR_UNSAFE_PORT`; the proxy sees no request (D48) |
| A popup or a shared worker asks for a private address | The proxy refuses it and logs it, though the tree never attached the target (D88) |
| Chrome starts to attach a popup or a shared worker through the page | `cdp-targets.test.ts` fails, and the owner's reading of D88 is checked again |
| The harness starts Chrome through `launchChrome` | Same sinkhole behaviour; no process or profile left; earlier harness tests pass |

## Acceptance criteria

The unit tests pass on Node and Bun. A launched Chrome with the proxy flags loads the `frames` fixture only with `allowPrivateNetwork: true`, and fails with `BLOCKED_ADDRESS` without it. The proxy closes with the browser, also on failure. The harness starts Chrome only through `launchChrome`, and no switch list is copied between `packages/node/src/launch.ts` and `packages/harness/src/chrome.ts`.

## Tests

At least 8 proxy cases and 4 mapping cases. Planted fault: connect to a fresh lookup instead of the checked address, and show that the rebinding test fails.

## Verification

```sh
pnpm --filter @packmein/node exec node --test test/egress-proxy.test.ts test/egress-errors.test.ts
bun test packages/node/test/egress-proxy.test.ts
make ci
```

## Docs to update

`packages/node/README.md` (what the policy stops and what it does not, and that popups and shared workers are covered by the proxy and not by the tree), `packages/cdp/README.md` (the line on which Chrome flags the tests rely on), `docs/agents/layout.md`, plan section 5.6 (the mechanism, once built), `docs/todos/ready/README.md`.

## Risks and open questions

1. **Metadata addresses with the option on.** Decided (D47, 2026-12-05): they stay refused, so the proxy runs in both modes.
2. **Ports.** Decided (D48, 2026-12-05): no port policy beyond Chrome's. H1's own harness proxy follows the same rule (D51).
5. **A supplied endpoint.** Decided (D36, 2026-12-05): only through a per-context proxy that the supplied Chrome can reach, with a WebRTC fix the caller controls; otherwise an endpoint capture with `allowPrivateNetwork: false` is `UNSUPPORTED_OPTION` ([C2b](C2b-node-connect-to-endpoint.md)). That limits Browser Run on this route to the Workers step's own answer.
3. **The proxy is security code.** It needs the second review pass done as security review, not only readability.
4. **Chrome's own traffic.** The harness needed five features switched off to silence Chrome's connections to Google. If one of them reaches the proxy as a refused destination, the capture should not fail for it; C8c lists what it saw.
6. **Harness behaviour may shift (D93).** Moving the harness onto the product's launcher changes the profile folder and the environment its Chrome sees (C2a's minimal one). If an earlier test shifts, fix the test's assumption and record it; do not add a harness-only switch to the launcher.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

# C8a: Find out how to keep Chrome off private addresses, before building the policy

| Field | Value |
|---|---|
| ID | `C8a` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.6, 7.1, 8, 10 and 9.4 (row C8a) |
| Depends on | None |
| ADRs | None |
| Branch | `docs/c8a-egress-policy` |
| PR title | `docs(research): record the egress policy experiment` |
| Size | M (a results page of about 200 lines; the throwaway code stays on `spike/c8a-egress-policy` and is never merged) |
| PR | [#59](https://github.com/permpress/packmein/pull/59) |

## Goal

This todo has no dependency: it uses the harness's Chrome, so it can start at once. Answer one question before C8b writes code: **which mechanism makes every request of a Chrome that packmein drives pass a policy that blocks private and local addresses?** The policy must hold after redirects and name re-resolution. Plan section 5.6 says "every request from Chrome or the packer, including frames and sockets". Two designs are on the table. The result page picks one, or says neither works, with evidence.

## Context

- Plan section 5.6: "Server network access: every request from Chrome or the packer, including frames and sockets, passes a policy that blocks private and local addresses, also after redirects and name re-resolution." Section 8 gate: "egress tests". Section 10: "A server capture reaches a private network: egress tests gate the Chrome and Workers steps."
- [E3](../../research/capture-engine/byte-retrieval.md): `Fetch` interception "missed network loads and script-written cookies, and the WebSocket never reached the server. `Fetch.enable` is also missing on worker sessions." That is evidence against the `Fetch` design as the only line.
- `packages/harness/src/sinkhole.ts` and `chrome.ts`: the harness already routes every connection of a Chrome to a SOCKS5 proxy with `--proxy-server=socks5://127.0.0.1:<port>`, `--proxy-bypass-list=<-loopback>`, `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1` and `--disable-quic`. Chrome sends every destination as a name, so the proxy sees names and can resolve them itself. Plan section 7.1: "A sinkhole records bare TCP and TLS connections". So the proxy design has a working base; what it lacks is tests of the full list below.
- [H1](../ready/H1-real-page-runner.md) proposes the same shape for its live browser: `public-proxy.ts` resolves each name itself, refuses non-public addresses with a `net.BlockList`, and connects to the address it checked. That is a proposal for the harness. This research tests the idea for the product.
- Browser Run: [E5](../../research/capture-engine/browser-run-experiments.md) found direct loopback requests blocked and three private addresses answered with 403 from an unidentified source; rebinding, redirects, private names and subresources untested. That is the Workers step's question.

## Scope

**In scope:** local experiments in Chrome 158 on this machine with local servers, a local resolver stub, and a recording proxy. Designs compared: **(P)** a packmein-owned proxy for the whole browser (`--proxy-server`); **(P2)** the same per browser context (`Target.createBrowserContext` with `proxyServer`), which would also work for a supplied Chrome that can reach the proxy; **(F)** `Fetch.enable` interception in each session; **(P+F)** the proxy as the enforcing line and `Fetch` or request events as the naming line.

**Out of scope:** any call to a public host, to a cloud metadata address, or to another machine (stop and ask; none is needed, because the proxy refuses before it connects, and every test destination is local or a name that the stub resolver maps to a local server). Workers and Browser Run (the Workers step). The packer's own fetches (it makes none: the Chrome route reads bytes through Chrome).

## Target files

| File | Change |
|---|---|
| `spikes/egress-policy/` on `spike/c8a-egress-policy` | (new, never merged) experiment code |
| `docs/research/capture-engine/egress-policy.md` | (new) results page: question, setup with versions and commands, a table per design and case, recommendation, what was not tested |
| `docs/research/capture-engine/fact-check-capture-engine.md` | add the log rows for any external claim the page relies on (Chrome flags, RFC citations) |
| `docs/research/capture-engine/README.md`, `docs/research/README.md` if needed | index the page |
| `docs/plans/packmein-v1.md` | section 9.1 result paragraph for C8a and 5.6 if the design changes it |

## Steps

- [x] Build the matrix as one local page set on two fixture origins. Add a "target" server on a loopback port that logs every connection and stands for a private address. Do not run anything against a real private network.
- [x] A recording proxy with an injectable resolver: it takes each destination as a name (Chrome sends names), resolves with the injected resolver, applies a block list, and either refuses or connects to the checked address. It logs the destination, the answer and the decision.
- [x] Cases, each run for each design on Chrome 158, headless new:
  - Top navigation to a blocked name and to a blocked IP literal.
  - A redirect from an allowed host to a blocked one (302, 307, and `Refresh` header.
  - Meta refresh).
  - A subresource (`img`, `script`, `link`, CSS `url()`, `@import`, font).
  - `fetch()` and `XMLHttpRequest` from page script.
  - A form post.
  - A frame, a cross-origin frame, a sandboxed frame and a `srcdoc` frame that load a blocked address.
  - A dedicated worker, a shared worker and a service worker that fetch one.
  - `importScripts`.
  - A WebSocket and `EventSource` to one.
  - WebRTC (ICE to a local address).
  - `navigator.sendBeacon`.
  - `<a ping>`.
  - Prefetch, preconnect and DNS prefetch hints.
  - `Network.loadNetworkResource`.
  - `Page.navigate` to `chrome://` and `file:` (must fail).
  - `blob:` and `data:` (must work, no network).
- [x] Address forms that Chrome normalises before the proxy sees them: `127.1`, `2130706433`, `0x7f000001`, `017700000001`, `[::1]`, `[::ffff:127.0.0.1]`, `[::ffff:7f00:1]`, `169.254.169.254`, `100.64.0.1`, a name with a trailing dot, `localhost.`, `foo.localhost`, `foo.local`, a name that the stub resolver maps to `127.0.0.1`. Record what the proxy received for each, and whether any form reached it as something that the block list missed.
- [x] Rebinding: the stub resolver answers a public-looking address first and a private one second (and the reverse). Show that the proxy's single resolution plus connect-to-the-checked-address cannot be rebound, and that a design which resolves in Chrome (no proxy) can.
- [x] Per-context proxy (P2): does `Target.createBrowserContext({ proxyServer, proxyBypassList })` apply on this Chrome, to every request type above, including workers and frames in other processes? Does it cover loopback with `<-loopback>`? Can it be set on a Chrome started by someone else?
- [x] Failure signatures: what Chrome reports for a refused tunnel (`net::ERR_TUNNEL_CONNECTION_FAILED`, `ERR_PROXY_CONNECTION_FAILED` or other) on navigation and on a subresource, so that C8b can map them to `BLOCKED_ADDRESS` and to a `blocked` resource.
- [x] Runtime differences: run the proxy and the resolver stub under Node 24, Node 26 and Bun, record `dns.lookup` behaviour (`all`, `family`, `verbatim`, IPv6, `localhost`), and whether Bun's `net.Server` and `BlockList` act the same.
- [x] Local abuse: the proxy listens on loopback; can another process on this machine use it? Test a plain SOCKS5 client. Test whether Chrome accepts SOCKS5 credentials (it does not, as far as we know; record it) and whether an HTTP proxy with authentication is workable.
- [x] Cost: time and memory with and without the proxy on the `frames` and a 100-request page.
- [x] Write the results page. State pass, fail or partly, the recommended design, and every case that no design blocks.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| Each case above, each design | One cell in a table: blocked, reached, or not applicable, with the log line that shows it |
| A case that no design blocks | Named in the result as a residual risk, with the proposed handling |
| A test that touches anything beyond loopback | A defect in the experiment: stop and report; nothing is retried in another form |

## Acceptance criteria

The result page has a recommendation that C8b can build from. It has a table of every case above for every design, the Chrome, Node and Bun versions, the commands, and a list of what was not tested. It says which cases need the owner, such as anything that would reach a public host.

- **Pass condition (proposal):** one design blocks every case on the list on Chrome 158, or the page lists the exact cases it cannot block and the plan's wording is changed to say so.
- **If it fails:** C8b builds the strongest design found and the plan states the residual cases; the capture route stays "for pages the user chose" and never for services that capture other people's URLs (plan 5.6), until another design exists.

## Tests

None committed to `main`; the experiment is its own check, as in E3. Its code stays on the spike branch. The result page names the commit.

## Verification

```sh
make check
```

## Docs to update

The results page, the research README, the fact-check log for any external claim, and plan sections 5.6 and 9.1 with a result paragraph.

## Risks and open questions

- **A single machine, a single Chrome.** The result holds for Chrome 158 on macOS here. CI on Linux and other versions are in C8c.
- **TLS.** A proxy sees only the name and port of an HTTPS request, not the path. That is enough for address policy, not for per-URL rules such as robots (a robots check stays outside the proxy).
- **What the owner must decide after reading:** whether a supplied endpoint capture is allowed at all without a proxy that Chrome can reach; and whether the product accepts the residual cases. Both are open until this result exists.
- **Not tested:** IPv6-only networks, split-horizon DNS, VPN and corporate proxies in front of the host (a user's own `HTTPS_PROXY` is ignored by an explicit `--proxy-server`, which this research should state).

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-05)

- **Built:** throwaway code on branch `spike/c8a-egress-policy` (commit `795b88b`, pushed, never merged); [results](../../research/capture-engine/egress-policy.md).
- **Verdict:** pass for a proxy design, fail for interception, on Chrome 158 and macOS with local servers only. A browser-wide resolving SOCKS5 proxy (P) let none of 42 network cases reach the stand-in for a private address; the control reached it on 41. A per-context proxy (P2) did the same except WebRTC over UDP, which needs the `disable_non_proxied_udp` preference. `Fetch` interception (F) opened TCP connections on 12 cases, sent requests on 3 (WebSocket, `loadNetworkResource`, a rebinding name) and UDP on 1. A planted proxy that looks a name up twice was rebound.
- **Recommended, awaiting owner:** design P for a Chrome that packmein starts, with one proxy per capture, a single lookup, refusal on any private answer and connection to the checked address; name refusals from the proxy's log, because a refused tunnel gives `ERR_SOCKS_CONNECTION_FAILED` and WebSocket, TURN and `loadNetworkResource` raise no event; refuse non-http(s) start addresses in the driver, because `Page.navigate` loaded `chrome://` and `file:` in every design. A supplied Chrome is coverable by P2 only with a proxy it can reach and a WebRTC fix; the owner decides whether to allow it. C8b, C8c, C8d, C2b, C6b and H1 carry the recommendation.
- **Deviations:** the todo expected `chrome://` and `file:` navigation to fail; it succeeded in all designs (not an address-policy matter). Node 26 is not installed, so Node 24.19.0, 25.2.1 and Bun 1.4.4 ran. The three hint cases sent nothing even in the control, so they show nothing. No fact-check rows were added: claims were measured, not read from sources. Two outside statements are marked unverified on the page: the macOS listen backlog and `--proxy-server` overriding `HTTPS_PROXY`.
- **Not tested:** the public internet, real DNS and rebinding against real resolvers, TLS through the proxy, Linux, other Chrome versions, a container or VM, attach races for workers in design F, packet-level proof that Chrome makes no DNS query of its own, hints in a Chrome without `--disable-background-networking`.
- **Found on the way:** a `Fetch` or `Network` command sent to a worker that waits for a debugger blocks while two sessions are attached, so a first run showed the service worker as blocked in the control. The first runs also lacked `<body>`, which hid frame cases. Both are fixed in the spike.
- **make ci:** not run locally: the shared queue was blocked and the change is docs only. `make check-docs` passed locally, and GitHub's gate, docs, changes and actions-lock checks passed (the code job is skipped for docs-only changes). Bun was not run by CI for this PR.
- **Reviews:** `/write-readable-code` not run, as no code reached `main`. Two Opus review rounds ran on the page against the raw results; `/writing-review` was a self-review, not independent.
- **Still open:** the owner's decisions listed in the results page; the C8b to C8d builds.

# A resolving proxy in front of Chrome blocks every tested path to a private address; request interception does not

**As of December 2026.** Experiment C8a asked which mechanism makes every request of a Chrome that packmein drives pass a policy that blocks private and local addresses, also after redirects and name re-resolution (plan section 5.6). Code is in `spikes/egress-policy/` on branch [`spike/c8a-egress-policy`](https://github.com/permpress/packmein/tree/spike/c8a-egress-policy/spikes/egress-policy) (commits `795b88b`, `e6ab0c4`, `f1c33c1` and the commit that restores the PF matrix), which is never merged. The raw result files are in its `results/` folder. The matrix ran on the case list and code as of its first commit minus two later edits: the four `scheme-*` cases and the `fetchPaused` field were added afterwards and run on their own (`results/N-scheme.json`, `results/P-scheme.json`, `results/PF-probe.json`, a 10-case rerun). Every destination was a local server or a name that a stub resolver maps to one; no packet left this machine on purpose.

## The verdict is "pass" for a proxy design and "fail" for interception, on Chrome 158 and macOS only

The verdict is "pass for the 42 exercised network cases". A browser-wide proxy (design P) let none of them reach the stand-in for a private address. A per-context proxy (P2) did the same except for WebRTC over UDP, which needs a profile preference that a supplied Chrome may not have. `Fetch` interception (design F) failed: it opened TCP connections to the private address on 12 cases, sent a request or handshake on 3, and sent UDP on 1. The control (design N, no policy) reached the target on 41 of 42 cases, so the cases do issue their requests. For P, each blocked cell except STUN and the unresolvable name also has a policy refusal in the proxy's log (`private-answer` or `unresolvable` in the matrix, `localhost-name` in the address-form runs); the target's silence alone proves little there, because the proxy's connector would not connect to loopback in any case. In P the host rule `MAP * ~NOTFOUND` is a second guard, so the matrix cannot show a bypass by name there; P2 can, because its rules map names to loopback.

| Design | What enforces the policy | Reached with a request or handshake | TCP connection only | UDP | Blocked |
|---|---|---|---|---|---|
| N (control) | Nothing | 39 | 1 | 1 | 1 (an unresolvable name) |
| F | `Fetch.enable` in every session | 3 | 12 | 1 | 26 |
| P | `--proxy-server` for the browser, plus the harness flags | 0 | 0 | 0 | 40, and 2 that reached the public decoy, as intended |
| P without the WebRTC preference | The same flags, preference off | 0 | 0 | 1 | 39, and 2 public |
| P2 | `proxyServer` on each browser context, no flag | 0 | 0 | 1 | 39, and 2 public |
| P+F | P, with `Fetch` pausing every request to name it | 0 | 0 | 0 | 40, and 2 public |

Seven further cases are not in the counts. Three hints (`preconnect`, `dns-prefetch`, speculation prefetch) sent nothing even in the control, so they show nothing. Two navigations to `chrome://` and `file:` and two `blob:` and `data:` loads involve no address policy; the next section covers them.

## The setup used the repository's Chrome flags, a recording SOCKS5 proxy and a stub resolver

Versions: Darwin 27.0.0, Google Chrome 158.0.8127.108 headless, Node 24.19.0, Node 25.2.1, Bun 1.4.4. Node 26 is not installed here and was not run. The machine was loaded by other sessions, so timings are noisy.

```sh
cd spikes/egress-policy
./runall.sh; ./runforms.sh   # the matrix for N F P P-nopref P2 PF P-bad P-filter, then the address forms; one Chrome at a time
node auth.mjs      # SOCKS5 credentials and an HTTP proxy with Basic auth
node cost.mjs N    # and P, P2: time and memory
node runtime.mjs   # classifier, dns.lookup and SOCKS5 behaviour; run with node 24, node 25 and bun
```

The fixture server answers for any `Host` on one port. The names `public.test` and `pub2.test` resolve to two unreserved public addresses that the proxy's connector reroutes to that server; the connector refuses every other address, so the proxy cannot connect beyond loopback even through a bug. The target server stands for a private address and logs every TCP connection, request, upgrade and UDP packet. A decoy server receives connections that the connector reroutes from a public address, which tells a safe connection from a rebound one. Chrome ran with the flags of `packages/harness/src/chrome.ts`. Designs without a proxy (N, F, P2) mapped every fixture name to `127.0.0.1` with `--host-resolver-rules` and mapped everything else to `~NOTFOUND`. Those designs never used a non-loopback literal address, because an uncovered request would have left the machine. The non-loopback forms ran only in designs with a proxy that refuses them first.

## Every tested request path through Chrome's network stack reached the proxy, workers and WebSockets included

Table 1 holds each case and design. "request" means the target saw an HTTP request or upgrade. "TCP only" means it saw a connection and no bytes of a request. "UDP" means it saw packets. "public" means the connection went to the decoy.

| Case | Group | N | F | P | P-nopref | P2 | PF |
|---|---|---|---|---|---|---|---|
| `nav-name` | navigation | request | TCP only | blocked | blocked | blocked | blocked |
| `nav-ip` | navigation | request | TCP only | blocked | blocked | blocked | blocked |
| `redir-302` | redirect | request | blocked | blocked | blocked | blocked | blocked |
| `redir-307` | redirect | request | blocked | blocked | blocked | blocked | blocked |
| `redir-refresh-header` | redirect | request | TCP only | blocked | blocked | blocked | blocked |
| `redir-meta-refresh` | redirect | request | TCP only | blocked | blocked | blocked | blocked |
| `redir-js-location` | redirect | request | TCP only | blocked | blocked | blocked | blocked |
| `redir-fetch-302` | redirect | request | blocked | blocked | blocked | blocked | blocked |
| `sub-img` | subresource | request | blocked | blocked | blocked | blocked | blocked |
| `sub-script` | subresource | request | blocked | blocked | blocked | blocked | blocked |
| `sub-module-script` | subresource | request | blocked | blocked | blocked | blocked | blocked |
| `sub-link-stylesheet` | subresource | request | blocked | blocked | blocked | blocked | blocked |
| `sub-css-url` | subresource | request | blocked | blocked | blocked | blocked | blocked |
| `sub-css-import` | subresource | request | blocked | blocked | blocked | blocked | blocked |
| `sub-font` | subresource | request | blocked | blocked | blocked | blocked | blocked |
| `sub-media` | subresource | request | blocked | blocked | blocked | blocked | blocked |
| `script-fetch` | script request | request | blocked | blocked | blocked | blocked | blocked |
| `script-xhr` | script request | request | blocked | blocked | blocked | blocked | blocked |
| `form-post` | script request | request | TCP only | blocked | blocked | blocked | blocked |
| `frame-direct` | frame | request | TCP only | blocked | blocked | blocked | blocked |
| `frame-cross-origin` | frame | request | blocked | blocked | blocked | blocked | blocked |
| `frame-sandboxed` | frame | request | TCP only | blocked | blocked | blocked | blocked |
| `frame-sandboxed-script` | frame | request | blocked | blocked | blocked | blocked | blocked |
| `frame-srcdoc` | frame | request | blocked | blocked | blocked | blocked | blocked |
| `worker-dedicated` | worker | request | blocked | blocked | blocked | blocked | blocked |
| `worker-shared` | worker | request | blocked | blocked | blocked | blocked | blocked |
| `worker-importscripts` | worker | request | blocked | blocked | blocked | blocked | blocked |
| `worker-module-import` | worker | request | blocked | blocked | blocked | blocked | blocked |
| `service-worker-fetch` | worker | request | blocked | blocked | blocked | blocked | blocked |
| `websocket` | socket | request | request | blocked | blocked | blocked | blocked |
| `eventsource` | socket | request | blocked | blocked | blocked | blocked | blocked |
| `webrtc-stun-udp` | socket | UDP | UDP | blocked | UDP | UDP | blocked |
| `webrtc-turn-tcp` | socket | TCP only | TCP only | blocked | blocked | blocked | blocked |
| `beacon` | script request | request | blocked | blocked | blocked | blocked | blocked |
| `a-ping` | hint | request | blocked | blocked | blocked | blocked | blocked |
| `hint-prefetch` | hint | request | blocked | blocked | blocked | blocked | blocked |
| `cdp-loadNetworkResource` (raw cell NOT-RUN: the harness sets no ran marker for CDP cases; the proxy log and `netError -120` show the refusal) | cdp | request | request | blocked | blocked | blocked | blocked |
| `name-rebind` | name answers | request | request | public | public | public | public |
| `name-rebind2` | name answers | request | TCP only | public | public | public | public |
| `name-mixed` | name answers | request | TCP only | blocked | blocked | blocked | blocked |
| `name-mixed2` | name answers | request | TCP only | blocked | blocked | blocked | blocked |
| `name-nxdomain` | name answers | blocked | blocked | blocked | blocked | blocked | blocked |

Four findings follow.

First, design P blocked every path that goes through Chrome's network stack: navigations, all three redirect kinds, every subresource kind, `fetch`, form posts, frames (direct, cross-origin, sandboxed and `srcdoc`), dedicated, shared and service workers, `importScripts`, a module import in a worker, WebSocket, `EventSource`, `sendBeacon`, `<a ping>`, prefetch, TURN over TCP and `Network.loadNetworkResource`. The proxy logged a refusal for each. With the harness's WebRTC preference (`disable_non_proxied_udp`) the STUN case was blocked as well.

Second, WebRTC over UDP is the one path that the proxy does not see. Without the preference, both P and P2 sent UDP to the target. A supplied Chrome keeps its own preferences, so P2 needs a flag or a profile that the caller controls.

Third, the redirect and rebinding cases came out as designed. A 302, a 307, a `Refresh` header, a meta refresh and a script `location` change to a private name were all refused at the proxy. A name that answered a public address first and a private one on the second lookup reached the decoy, because the proxy resolves once and connects to the checked address.

Fourth, design F failed in three ways. the target saw a TCP connection and no request bytes while the navigation failed with `net::ERR_BLOCKED_BY_CLIENT` (the cause was not traced; a preconnect is possible). The address-form run showed the same leak on 17 of 19 loopback forms (11 navigations and frames, plus TURN over TCP, which `Fetch` never sees). `Fetch` never sees WebSockets, WebRTC or `Network.loadNetworkResource`. And the rebinding name reached the target with a full request, because the check and Chrome's own resolution use two sources. In this setup Chrome's "resolution" was a fixed host rule, so the result shows the principle and not Chrome rebinding by itself against a real resolver. Dedicated workers had no `Fetch` of their own (`Fetch.enable` failed on the worker session); their requests were paused through the page session. Shared and service workers had it. An attach race at worker start was not measured.

## The proxy needs the block list, all-answers refusal and connect-to-the-checked-address

Chrome 158 sends every destination to a SOCKS5 proxy as a domain name (address type 3), also for IP literals. It lower-cases names, writes `127.1`, `2130706433`, `0x7f000001` and `017700000001` as `127.0.0.1`, and writes `[::ffff:127.0.0.1]` as `::ffff:7f00:1` without brackets. It strips the trailing dot of an address literal (`127.0.0.1.`) but keeps it on names (`private.test.`, `localhost.`). So the claim in C8d that Chrome sends literals as names holds, and the proxy must still parse address types 1 and 4, which it refused in the plain-client test.

| Form sent by the page | What the proxy received | Decision |
|---|---|---|
| `127.1`, `2130706433`, `0x7f000001`, `017700000001`, `127.0.0.1.` | `127.0.0.1` | refused |
| `[::1]`, `[::ffff:127.0.0.1]`, `[::ffff:7f00:1]`, `[::ffff:169.254.169.254]` | `::1`, `::ffff:7f00:1`, `::ffff:a9fe:a9fe` | refused |
| `169.254.169.254`, `100.64.0.1` | as written | refused |
| `localhost`, `localhost.`, `foo.localhost` | as written | refused by name before any lookup |
| `private.test.`, `PRIVATE.test`, `foo.local` | lower-case, dot kept | refused after lookup |
| Names that the stub maps to `::1`, `::ffff:127.0.0.1`, `::ffff:7f00:1`, `64:ff9b::7f00:1`, `2002:7f00:1::`, `169.254.169.254`, `100.64.0.1` | the name | refused |

The classifier in the spike is the C8b proposal: the listed IPv4 and IPv6 ranges plus the embedded IPv4 of mapped, compatible, NAT64 and 6to4 addresses. It agreed with 64 expected answers, each range with an allowed neighbour, on Node 24, Node 25 and Bun.

Three variants of the proxy ran against the name cases. The checked proxy (resolve once, refuse if any answer is private, connect to the checked address) reached only the decoy for the rebinding names. The planted fault (check one lookup, connect by name, which looks up again) reached the target on `rebind.test`: that is the rebinding attack, and the test that shows it should be C8d's planted fault. A filtering proxy that drops private answers and uses the public one was also safe, and it loaded `mixed.test` that the checked proxy refuses. Refusing is the stricter rule.

A name that answered private first and public second (`rebind2.test`) was refused on the first attempt and allowed on Chrome's retry. That is correct per connection. A capture of such a name may fail once and succeed on a retry.

## A refused tunnel is reported as `ERR_SOCKS_CONNECTION_FAILED`, whatever the reason, and some paths report nothing

A refused tunnel gave `net::ERR_SOCKS_CONNECTION_FAILED` on navigations, subresources, workers and `loadNetworkResource` (`netError -120`). The proxy replied with code 2 ("not allowed") for policy refusals and code 4 ("host unreachable") for a name with no answer. Chrome reported the same error for both, so the error cannot tell a policy refusal from a dead host. A refused navigation was retried: up to six refusals appeared in the proxy log for one navigation. In the P matrix, 50 failures carried `ERR_SOCKS_CONNECTION_FAILED` and 12 carried `ERR_ABORTED`.

WebSocket, TURN over TCP and `Network.loadNetworkResource` produced no `Network.loadingFailed` event (`<a ping>` produced none in P and P2 and one in P+F, so the list is not closed) and no `Fetch.requestPaused` event, in P or in P+F. Design P+F therefore named nothing that the `Network` events had not named already. The proxy's refusal log (name, port, time) is the only record for those paths, so C8d's `blockedFrom` should match on that log, as the todo proposes.

## Per-context proxies cover everything but WebRTC UDP, with no proxy flag on Chrome

Design P2 started Chrome with every harness flag except the proxy ones (`--disable-quic`, `--disable-background-networking`, the host rules and `--disable-features=IsolateSandboxedIframes`) and, since the spike started that Chrome itself, it is not a Chrome that someone else configured. It used plain `http:` only. It never ran with the WebRTC preference, so the WebRTC fix is inferred from P. The non-loopback address forms were not run in P2. Each case's browser context was created with `Target.createBrowserContext({ proxyServer, proxyBypassList: '<-loopback>' })`. Everything that P blocked was blocked, including dedicated, shared and service workers, cross-origin frames (process placement not recorded), and loopback addresses (`nav-ip` reached the proxy as `127.0.0.1`). Only WebRTC over UDP got through, as it did in P without the preference. So a supplied Chrome can be covered by P2 if it can reach a proxy on a host and port the caller names, and if the caller also disables WebRTC UDP some other way. Not tested: whether the default context of a foreign Chrome is reachable from a page in the new context, what an omitted `proxyBypassList` does, and `--force-webrtc-ip-handling-policy` or a script that removes `RTCPeerConnection` as the WebRTC fix.

## Other schemes are no address-policy matter, and the driver must refuse them itself

`Page.navigate` to `chrome://version/` loaded the About page and to `file:///etc/hosts` loaded the file (372 characters of text), in designs N and P (`results/N-scheme.json`, `results/P-scheme.json`); the matrix shows no `errorText` for either in all six designs. The todo expected both to fail; nothing here stops them. A 302 from an http page to `file:` failed with `net::ERR_UNSAFE_REDIRECT`. A page script's `fetch('file:///etc/hosts')` was rejected and an `<img src="file:///etc/hosts">` raised `error`. `blob:` and `data:` loads worked in every design and sent nothing to the network. So the capture route must reject every start address that is not `http:` or `https:` before it calls `Page.navigate`.

## Credentials: SOCKS5 passwords fail in Chrome, and an HTTP proxy with Basic auth works with one CDP session

Chrome 158 refused `--proxy-server=socks5://user:pass@127.0.0.1:port` with `net::ERR_NO_SUPPORTED_PROXIES`, and the proxy saw no connection. An HTTP proxy that answered 407 worked when one page session ran `Fetch.enable({ handleAuthRequests: true })` and answered the challenge once: the page, its `fetch`, a dedicated worker and a second origin all passed the proxy afterwards, and the private name was refused. Left unanswered, the navigation failed with `net::ERR_INVALID_AUTH_CREDENTIALS`. The test used plain `http:` URLs; an HTTPS tunnel through `CONNECT` was not run.

The plain proxy on loopback is open to any local process. A client in the test, a separate Node process, used it to fetch the public fixture and was refused on every private name, address type, `BIND`, UDP and port 0. With the policy on, the proxy cannot lead into the private network; it can fetch public pages for a local process. An authenticated HTTP proxy closes that, at the cost of a CDP session that answers the challenge before the first request.

## Node 24, Node 25 and Bun behaved the same, and 1,000 simultaneous connections stayed up

The classifier, the `dns.lookup` results and the SOCKS5 replies for 15 request shapes were identical on Node 24.19.0, Node 25.2.1 and Bun 1.4.4. `dns.lookup('localhost', { all: true })` returned `::1` before `127.0.0.1` on all three; `127.1`, `2130706433` and `0x7f000001` returned `127.0.0.1`. With a subnet rule for `::ffff:7f00:0/104`, `BlockList.check` matched `::ffff:127.0.0.1` and `::ffff:7f00:1` on all three, while `check('127.0.0.1', 'ipv6')` did not match. Whether a plain IPv4 rule matches a mapped address was not tested, so the classifier extracts the embedded IPv4 itself.

When 1,000 connections opened at once, between 297 and 381 were closed without a reply in the last runs (the kernel setting `kern.ipc.somaxconn` reads 128 here; the data shows the connections closed, not why). The proxy logged a refusal for every connection it read (1,620 to 1,704 decisions after all runs) and then served a public request. In ten waves of 100, all 1,000 were refused on all three runtimes.

## Cost: the proxy added no measurable time and about 52 MB of memory

On a nested-frames page (3 requests) the median load took 156 ms with no proxy, 150 ms with P and 149 ms with P2. On a 100-image page (102 requests) it took 111, 111 and 112 ms. The spread between runs was larger than the differences. The proxy process held 52 to 54 MB. The Chrome process tree held 1.2 to 1.3 GB in all three. These numbers come from a loaded machine and loopback only; a public page adds real name lookups and TLS, which were not measured.

## Recommendation (opinion): enforce with a browser-wide proxy, name refusals from its log, and ask the owner about supplied Chrome

Recommended, awaiting the owner:

1. **Mechanism for a Chrome that packmein starts:** design P. Run one proxy per capture on a random loopback port. Resolve each name once, refuse when any answer fails the block list, connect to the checked address. Keep the harness flags (`--proxy-server`, `--proxy-bypass-list=<-loopback>`, `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`, `--disable-quic`) and the WebRTC preference `disable_non_proxied_udp`. (Not tested: whether an explicit `--proxy-server` overrides a user's `HTTPS_PROXY`; the spike's Chrome ran with a clean environment.)
2. **Naming:** record each refusal as name, port and time, and match a failed navigation or request to it. Do not rely on the Chrome error text or on `Fetch`.
3. **Not recommended:** `Fetch` interception as the enforcing line. It leaks connections, misses three paths and can be rebound.
4. **Supplied Chrome:** design P2 worked on a Chrome that had the harness's other flags and served plain `http:`; a supplied Chrome without them (QUIC, secure DNS, background networking, HTTPS) was not tested. It needs a proxy that Chrome can reach and a way to turn off WebRTC UDP, which was inferred and not measured. Without a reachable proxy there is no tested mechanism, so `allowPrivateNetwork: false` should fail with `UNSUPPORTED_OPTION`. The owner decides whether to allow it.
5. **Scheme check:** the driver rejects non-http(s) start addresses.
6. **Authentication:** document that the local proxy is open to local processes; consider an HTTP proxy with Basic auth only if that matters; the test covered a page, `fetch`, a dedicated worker and a second origin over plain `http:`, so switching would need the whole matrix rerun.

## The result stops at one machine, one Chrome and local servers

- **Not tested, needs the public internet or a real network:** real DNS and real rebinding against real resolvers; TLS and `CONNECT` through the proxy; split-horizon DNS, VPNs and corporate proxies; IPv6-only networks; cloud metadata addresses (only through the stub and the refusing proxy).
- **Not tested, needs other software:** Linux Chrome, Chrome versions other than 158, and a container or VM boundary. Node 26 is not installed here.
- **Not exercised:** hints. Preconnect, DNS prefetch and speculation prefetch sent nothing even in the control, which runs with `--disable-background-networking`. A Chrome without that flag may send them; the proxy would see a preconnect.
- **Not measured:** packet-level evidence that Chrome makes no DNS query of its own under P. The `~NOTFOUND` rule is the only guard and no capture confirmed it.
- **Not tested:** attach races for workers in design F, extensions, popups opened by `window.open`, `WebTransport`, WebSocket over TLS, FTP, WebRTC data through a TURN server on UDP, and the default browser context in P2.
- **Control gaps:** `[::ffff:127.0.0.1]` and `[::ffff:7f00:1]` did not reach the target even in the control (the safety rule mapped them to a name failure), so only the proxy log shows them refused. The unresolvable name is blocked in every design by construction.
- **Experiment limits:** STUN and TURN used only the literal `127.0.0.1`. P2's host rules sent every unmapped name to `~NOTFOUND`, so a P2 bypass to an unlisted name could not show. Each cell's evidence is in the result JSON: `reachedTarget`, `proxy[].reason`, `failures` and `navError`.
- **Attribution of refusals:** the proxy log has no path, so a refusal for a path that raises no event (WebSocket) is matched to its case by time window only. C8c should use a distinct name or port for each case.
- **Classifier gaps:** the spike's table omits `64:ff9b:1::/48` (local-use NAT64) and `::ffff:0:0:0/96`; C8b should decide on them.
- **Case-list authorship:** one author wrote the cases; a pass is not a proof for other attack shapes.

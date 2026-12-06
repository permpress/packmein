# C2b: Connect to a Chrome that someone else started, over a WebSocket

| Field | Value |
|---|---|
| ID | `C2b` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.3, 5.5 and 9.4 (row C2b) |
| Depends on | C2a, C1b |
| ADRs | None |
| Branch | `feat/c2b-node-endpoint` |
| PR title | `feat(node): connect to a supplied DevTools WebSocket endpoint` |
| Size | S (planned 150 lines with tests) |
| PR | — |

> **Decided 2026-12-05 (D36, D49).** A supplied Chrome may be captured only through a per-context proxy that it can reach, with a WebRTC fix that the caller controls (D36); otherwise `allowPrivateNetwork: false` raises `UNSUPPORTED_OPTION`. The message limit is counted in bytes and enforced by the transport (D49): `websocketConnection` takes `maxMessageBytes` and closes the socket with `message-too-large` when a message passes it, as early as the runtime lets it (the byte length of a text frame, measured before the message goes to the client). The client keeps `maxMessageChars` as a backstop.
>
> **Decided 2026-12-06 (D87).** The owner chose 'Keep it on (Recommended)' for `IsolateSandboxedIframes`. For a supplied Chrome this todo cannot set it: the browser runs with whatever its owner chose, so the capture must read sandboxed frames through their own sessions (C1b, C5b) and must not assume the feature is off. The README says so.

> **C8a result (2026-12-05), accepted by the owner (D36):** a per-context proxy set with `Target.createBrowserContext({ proxyServer, proxyBypassList })` worked on a Chrome that the spike did not set a proxy flag on, for every case but WebRTC UDP, with the harness's other flags set and plain `http:` only; a Chrome without those flags was not tested. It needs a proxy that the supplied Chrome can reach, and a WebRTC fix the caller controls. Without a reachable proxy the endpoint route says `UNSUPPORTED_OPTION` for `allowPrivateNetwork: false`. See the [C8a result](../../research/capture-engine/egress-policy.md).

## Goal

Support `--endpoint ws://...`: the capture drives a Chrome that the caller already runs, in a new isolated context, and leaves that Chrome running. Browser Run will take the same shape later.

## Context

- Plan section 5.1: "Find or connect to Chrome". Section 5.5: `--endpoint ws`. Section 5.3: with a supplied endpoint, `cookies: 'off'` raises `UNSUPPORTED_OPTION` "until a route is verified there", and a browser profile is Node and Bun only.
- [E3](../../research/capture-engine/byte-retrieval.md): Node 24's built-in `WebSocket` received a 127 MiB message and dropped at 129 MiB. [E5/E6 results](../../research/capture-engine/browser-run-experiments.md): over the Workers binding, 31 MiB messages pass and 33 MiB fail. Both say: read in chunks of 8 MiB or less.
- C1b makes the isolated context; this todo only brings the connection.

## Scope

**In scope:** `connectEndpoint(url, options)` returning the same `{ connection, version, close }` as C2a, over the runtime's built-in `WebSocket`; option checks for an endpoint (`UNSUPPORTED_OPTION` for `cookies: 'off'` and `{ profile }`); a close that disposes the context and leaves the browser; tests on Node and Bun against a Chrome that the test starts with `--remote-debugging-port`.

**Out of scope:** discovering an endpoint over HTTP (`/json/version`); authentication headers; egress on a supplied browser (C8a researches it, C8d decides); Browser Run itself (the Workers step).

## Target files

| File | Change |
|---|---|
| `packages/node/src/endpoint.ts` | (new) `connectEndpoint`, `websocketConnection` |
| `packages/node/src/unsupported.ts` | (new) `unsupportedForEndpoint(options)` names the options that the endpoint route refuses |
| `packages/node/src/index.ts` | exports |
| `packages/node/test/endpoint.test.ts` | (new) |
| `packages/harness/test/node-endpoint.test.ts` | (new) real Chrome with a debugging port bound to loopback |

## Steps

- [ ] Accept only `wss:` URLs, and `ws:` URLs whose host is loopback (any other scheme is `INVALID_INPUT`). A `ws:` URL to another host is `INVALID_INPUT`: cookie values and full control of the browser must not cross a network in clear text.
- [ ] (kept) Accept only `ws:` and `wss:` URLs as the scheme check. Anything else is `INVALID_INPUT`. A URL with a user name or password is `INVALID_INPUT` (a secret in an address ends up in logs); error messages show the origin only.
- [ ] `websocketConnection(socket)`: adapt the built-in `WebSocket` to `CdpConnection`. Text frames only; a binary frame is a protocol error. A close code of 1006 is reported with the note that a message may have been too large.
- [ ] `connectEndpoint`: connect within `connectMs` (default 10,000), call `Browser.getVersion`, apply the same version floor as C2a (`NO_BROWSER` below it), and return. A refused connection, a wrong URL or a server that is not Chrome is `NO_BROWSER` naming the origin.
- [ ] `close()` closes the socket only. The caller's context disposal (C1b) already removed what the capture made. It never sends `Browser.close`.
- [ ] Byte limit (D49): `websocketConnection(socket, { maxMessageBytes })` measures each text frame with `Buffer.byteLength` (or a `TextEncoder`) before delivering it. A frame over the limit closes the socket and reports `message-too-large`; its text is not delivered or kept in an error. Record in the README which runtime refuses a frame before the adapter sees it (Node's `WebSocket` dropped at 129 MiB in E3; Bun is unmeasured).
- [ ] `unsupportedForEndpoint`: `cookies: 'off'` and `cookies: { profile }` are returned by name. A cookie file works (C7b) and `isolated` works.
- [ ] Tests: a fake WebSocket server in the test process answering `Browser.getVersion`; the real-Chrome test starts Chrome with `--remote-debugging-port=0` on loopback and reads its `DevToolsActivePort` file.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `ws://192.0.2.10:9222/devtools/browser/x` (not loopback) | `INVALID_INPUT`, use `wss:` |
| `http://localhost:9222` or a path-less URL | `INVALID_INPUT`: a WebSocket URL is needed, the message says where to find it |
| `ws://user:pass@host/...` | `INVALID_INPUT`; the secret is not printed |
| Nothing listens on the port | `NO_BROWSER` naming the origin |
| The server answers but is not Chrome | `NO_BROWSER` |
| Chrome older than the floor | `NO_BROWSER` naming both versions |
| The connection drops mid-capture | Pending commands reject with the close reason; the browser is not touched |
| `cookies: 'off'` with an endpoint | `UNSUPPORTED_OPTION` naming `cookies: 'off'` |
| `cookies: { profile }` with an endpoint | `UNSUPPORTED_OPTION` naming `cookies.profile` |
| A 40 MiB message from the server | Arrives whole on Node; on Bun the result is recorded (see risks) |
| A text frame over `maxMessageBytes` (set small in the test) | The socket closes with `message-too-large`; the text is not delivered (D49) |
| Two captures on one endpoint at once | Two contexts; no cross-talk (C1b's test, repeated here over the socket) |

## Acceptance criteria

A capture's context is created and disposed on a Chrome the test started, and that Chrome is still running afterwards. Every row above has a test. The endpoint URL never appears in an error with credentials.

## Tests

`packages/node/test/endpoint.test.ts` (fake server, at least 7 cases), `packages/harness/test/node-endpoint.test.ts` (at least 3 cases, on Node and Bun). Planted fault: send `Browser.close` in `close()` and show that the "browser still running" test fails.

## Verification

```sh
pnpm --filter @packmein/node exec node --test test/endpoint.test.ts
node --test packages/harness/test/node-endpoint.test.ts
bun test packages/harness/test/node-endpoint.test.ts
make ci
```

## Docs to update

`packages/node/README.md` (what an endpoint changes), `docs/agents/commands.md` if the Bun test list changes, plan section 9.4.

## Risks and open questions

- **Bun's `WebSocket`.** Its maximum message size is unmeasured. If it is lower than Node's, the byte-retrieval chunks (8 MiB or less) still fit, but C12 must record it.
- **Egress on a supplied Chrome (decided, D36).** The launcher can set a proxy on a Chrome it starts. An endpoint Chrome may be on another machine, which cannot reach a proxy on this host. C8a tested `Target.createBrowserContext` with `proxyServer`; the owner accepted it only for a proxy that the Chrome can reach and a WebRTC fix the caller controls. Without both, `allowPrivateNetwork: false` raises `UNSUPPORTED_OPTION`; C8d wires the proxy and C8c tests the refusal.
- **Frame isolation on a supplied Chrome (D87).** A Chrome started with `--disable-features=IsolateSandboxedIframes` by its owner puts a sandboxed frame's requests on the page's session. C1b's test saw the same request in both settings, so the capture still works; the test of this todo does not turn the feature off.
- **A shared Chrome holds other pages.** The context isolates cookies and storage, not CPU or the user's tabs. The README says so.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

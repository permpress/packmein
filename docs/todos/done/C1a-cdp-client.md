# C1a: Create `@packmein/cdp` with a protocol client over a supplied connection

> **Owner decision first.** `scripts/check-package-direction.mjs` lets `@packmein/node` import only `@packmein/cdp`. This todo proposes that `cdp` re-exports the core names that `node` and `cli` need. If the owner prefers a core line in the `node` row of plan section 6, change this todo before claiming it.

| Field | Value |
|---|---|
| ID | `C1a` |
| Status | `ongoing` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 6 and 9.4 (row C1a) |
| Depends on | None |
| ADRs | [0004](../../decisions/0004-split-packages-under-packmein-scope.md) |
| Branch | `feat/c1a-cdp-client` |
| PR title | `feat(cdp): add a DevTools Protocol client over a supplied connection` |
| Size | M (planned 300 lines with tests; the harness client in `chrome.ts` is 120 lines without sessions, timeouts or abort) |
| PR | — |

## Goal

This todo has no dependency: the client reads no page, so it needs neither the walker nor B10, and it can start at once. Create the private package `@packmein/cdp` and give it one thing: a client that speaks the Chrome DevTools Protocol (CDP) over any connection the caller supplies. A package exists only when its step starts, so this todo creates it. It stays private until the owner says otherwise.

## Context

- Plan section 6: "Our own small client for the Chrome DevTools Protocol; Chromium only; no bundled browser." Package table: `@packmein/cdp` holds the client and the capture driver "over a supplied connection", so the same code can later run on Workers over a Browser Run socket.
- `packages/harness/src/chrome.ts`, `connect`: the working client for the harness. It speaks over two pipes, passes a session id per command but has no timeouts, no abort and no limit on message size, and is test-only. This todo does not import it or change it. Whether the harness later adopts this client is open (see the risks).
- [E3](../../research/capture-engine/byte-retrieval.md): a message of 127 MiB arrived and 129 MiB dropped the connection in Node's `WebSocket`; Chrome closed with code 1006 on a 97 MiB body. The client must name a message limit.
- `scripts/check-package-direction.mjs` lists `cdp: core, browser`, `node: cdp` and `cli: node`. So `@packmein/node` cannot import core, and `@packmein/cli` cannot import core or cdp. Proposed: this todo declares `@packmein/core` and re-exports from `@packmein/cdp` the names that node and cli need (`PackmeinError`, `ErrorCode`, `CaptureOptions`, `Report`, `Loss`, `CaptureItem`, `FetchResource`, `Spool`, `Sink`, `memorySpool`, `Verifier`, `pack`). The alternative is for the owner to add core to the `node` row of plan section 6 and the script. Owner decision.

## Scope

**In scope:** `CdpConnection` (the interface a caller implements), `CdpClient` (ids, replies, events, flat sessions, per-command timeout, abort, close), a fake connection for tests, the package files, and the layout and command docs.

**Out of scope:** pipe and WebSocket connections (C2a, C2b); targets and auto-attach (C1b); request tracking (C1c); any page work (C3 onward).

## Target files

| File | Change |
|---|---|
| `packages/cdp/package.json`, `tsconfig.json`, `tsconfig.test.json` | (new) private package `@packmein/cdp`, copy of `packages/browser`'s shape; `engines.node >=24`; dependency `@packmein/core` as `workspace:*` |
| `packages/cdp/src/reexports.ts` | (new) the core names that node and cli need, in one place |
| `packages/cdp/src/connection.ts` | (new) `CdpConnection` |
| `packages/cdp/src/client.ts` | (new) `CdpClient`, `CdpSession`, `CdpError` |
| `packages/cdp/src/index.ts` | (new) exports |
| `packages/cdp/test/fake-connection.ts`, `client.test.ts` | (new) in-memory connection and the unit tests |
| `packages/cdp/README.md` | (new) what the package is, that it is private, the message limit |
| `docs/agents/layout.md`, `docs/agents/commands.md` | the package row and its smoke script |
| `pnpm-lock.yaml` | the new workspace entry |

## Steps

- [ ] Copy the package shape from `packages/browser` (manifest, both tsconfigs, `smoke` script). Name it `@packmein/cdp`, `private: true`.
- [ ] Write `CdpConnection` (shape is a proposal):
  ```ts
  interface CdpConnection {
    send(message: string): void                       // one whole JSON message; the connection frames it
    onMessage(listener: (message: string) => void): void
    onClose(listener: (reason?: Error) => void): void
    close(): void
  }
  ```
- [ ] Write `CdpClient`: `send<Result>(method, params, { sessionId?, timeoutMs?, signal? })`, `on(listener)` for events with `{ method, params, sessionId? }`, `session(sessionId)` returning a `CdpSession` that fills in the id, and `closed` (an `AbortSignal` that carries the reason).
- [ ] Ids count up per client. A reply with an unknown id is ignored and counted (`unmatchedReplies`), not fatal: Chrome may answer after a timeout.
- [ ] A command timeout rejects only that command with `CdpError('timeout')`. Default `timeoutMs` is 30,000 (proposal). A late reply is ignored.
- [ ] An aborted `signal` rejects the command with the signal's reason and sends nothing more. The command already sent is left to finish; Chrome has no cancel.
- [ ] Message handling never throws out of the listener. A message that is not JSON, or not an object, closes the client with a `CdpError('protocol')` that holds the first 200 characters. This fails closed, as the harness does.
- [ ] A message longer than `maxMessageChars` (default 96 MiB; proposal from E3) is a protocol error. The limit is a constructor option so that Browser Run's 31 MiB can be set later.
- [ ] `close()` and `onClose` reject every pending command with the same reason, once. Sending after close rejects at once.
- [ ] Event listeners that throw do not stop other listeners or the reader; the error goes to an `onListenerError` option (default: ignore), so a page driver bug does not look like a protocol failure.
- [ ] Write the fake connection and the tests; update the docs.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| Two commands sent before either reply, replies in reverse order | Each resolves with its own result |
| A reply with `error` | The command rejects with `CdpError('command')` holding Chrome's code and message |
| A command with no reply within `timeoutMs` | Rejects with `CdpError('timeout')`; the client stays open; the late reply is ignored |
| `signal` aborted before `send` | Rejects with the reason; nothing is written |
| `signal` aborted while waiting | Rejects with the reason; the late reply is ignored |
| A reply for an id never sent | Ignored; `unmatchedReplies` counts it |
| An event with a `sessionId`, and one without | Delivered with the field as sent; `session(id)` listeners get only that session's events |
| Invalid JSON, a JSON array, or a number | The client closes with `CdpError('protocol')`; pending commands reject with it |
| A message over `maxMessageChars` | Same as invalid JSON, and the text of the message is not kept in the error |
| The connection closes with an error while commands are pending | All reject with that error, once; later `send` rejects |
| A listener throws | Other listeners still run; `onListenerError` receives the error |
| `send` is given params that cannot be turned into JSON (a `BigInt`) | Rejects with `INVALID_INPUT` before writing |

## Acceptance criteria

`pnpm --filter @packmein/cdp test` passes on Node and Bun with the fake connection only, with no Chrome. The package is private, builds, typechecks and passes the smoke script. `check-package-direction` accepts it. Knip reports no unused export: every name is exported from `index.ts` and used by a test.

## Tests

`node:test` in `packages/cdp/test`, offline, at least 14 cases (the table above, plus ordering and close). A planted fault: make the client resolve the wrong id when two replies cross, and show that the reverse-order test fails. Real-Chrome tests start in C1b; this todo adds none.

## Verification

```sh
pnpm --filter @packmein/cdp build
pnpm --filter @packmein/cdp exec node --test test/client.test.ts
bun test packages/cdp/test/client.test.ts
make ci
```

## Docs to update

`docs/agents/layout.md` (the package row), `docs/agents/commands.md` if a script is new, plan section 9.4 (mark the row), `docs/todos/ready/README.md`. No changeset (D23); the package is private.

## Risks and open questions

- **Hand-written protocol types.** Proposed: type only the methods and events the packages use, and check each against a real Chrome in C1b to C3. The alternative, generating types from Chrome's `browser_protocol.json`, adds a build step and a large file. Not decided.
- **The harness has its own client.** Two clients is duplicate code with different jobs. Proposed: leave the harness alone until C9b, then decide in that PR whether the harness's `connect` becomes an adapter over this client. jscpd may not flag it, because the code differs. Owner's call if it is more than a small change.
- **Default timeout, message limit.** Both are proposals taken from E3. The 96 MiB limit sits below the 100 MiB message that hung Chrome's driver in E8.
- **Bun.** The fake-connection tests run on Bun. Whether Bun's `WebSocket` and child-process pipes behave is C2a's and C2b's question.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

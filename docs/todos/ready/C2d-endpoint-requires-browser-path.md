# C2d: Require the browser path on a supplied endpoint

> **Decided 2026-12-06 (D99).** The owner chose 'Require the browser path (Recommended)': `connectEndpoint` accepts only a `/devtools/browser/` path.

| Field | Value |
|---|---|
| ID | `C2d` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.5 and 9.4 (decision D99) |
| Depends on | C2b |
| ADRs | None |
| Branch | `fix/c2d-endpoint-browser-path` |
| PR title | `fix(node): require a browser path on a supplied DevTools endpoint` |
| Size | S (under 200 changed lines) |
| PR | [#72](https://github.com/permpress/packmein/pull/72) built C2b; this todo has no PR yet |

## Goal

Make `connectEndpoint` refuse a WebSocket address whose path is not `/devtools/browser/<id>`, so that a page address (`/devtools/page/<id>`) fails at once with a clear error instead of connecting and then failing to create contexts.

## Context

- [C2b](../done/C2b-node-connect-to-endpoint.md), Deviations: "Any path is accepted, because a hosted browser has its own. A page address (`/devtools/page/<id>`) connects but cannot create contexts." The owner chose to require the browser path (D99), which also settles C2b's open question 2.
- `packages/node/src/endpoint.ts`: `connectEndpoint(url, options)` and its checks for scheme and loopback host. `packages/node/test/endpoint.test.ts`: 28 cases on a fake server.
- Chrome's own browser endpoint is `ws://127.0.0.1:<port>/devtools/browser/<uuid>`, as `DevToolsActivePort` lists it.

## Scope

**In scope:** the path check for `ws:` on a loopback host and for `wss:`, its error, tests and the README note.

**Out of scope:** hosted browsers whose address has another shape (the Workers step gives them their own route, and `wss:` is checked here only for the same path form, which a hosted Chrome that exposes the protocol also uses; if one does not, the Workers step changes the rule on purpose); the close wait (D100); credentials in the address (C2b already hides them).

## Target files

| File | Change |
|---|---|
| `packages/node/src/endpoint.ts` | check the path after the scheme and host checks |
| `packages/node/test/endpoint.test.ts` | the cases below |
| `packages/node/README.md` | the accepted path form |

## Steps

- [ ] Parse the address with `URL`. Accept only a pathname that matches `^/devtools/browser/[0-9A-Za-z._~-]+$`, with exactly one id segment. Check the pathname as the parser gives it, not a decoded copy, so an encoded slash (`%2F`) or dot segment cannot slip past.
- [ ] Refuse anything else with `PackmeinError('INVALID_INPUT', ...)` whose message says the address must be a `ws://` or `wss://` DevTools browser address of the form `/devtools/browser/<id>` and does not echo the path, the query or the fragment (they may hold a token). The existing rule that credentials never appear in an error stays.
- [ ] A query or a fragment on a browser path is refused too, because Chrome's address has neither and a hosted service that wants a token in the query is a Workers-step question.
- [ ] Run the check before any connection is opened, so a refused address makes no network call.
- [ ] Tests, then the README note.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| `ws://127.0.0.1:9222/devtools/browser/abc-123` | Connects |
| `wss://host.example/devtools/browser/abc` | Passes the path check; the rest is as in C2b |
| `ws://127.0.0.1:9222/devtools/page/abc` | `INVALID_INPUT`; no connection opened |
| `ws://127.0.0.1:9222/` and `ws://127.0.0.1:9222` | `INVALID_INPUT` |
| `/devtools/browser/` (no id) and `/devtools/browser/a/b` | `INVALID_INPUT` |
| `/devtools/browser/abc?token=x` and `#frag` | `INVALID_INPUT`; the message holds neither the query nor the fragment |
| `/devtools/browser/%2e%2e/page/abc`, `/devtools/browser/..%2Fpage/abc`, `/devtools/browser/abc%2F..` | `INVALID_INPUT` |
| `/DEVTOOLS/BROWSER/abc` and `/devtools/browser/abc/` | `INVALID_INPUT` (the path is case-sensitive, with no trailing slash) |
| A path with a NUL, a backslash, a space or non-ASCII | `INVALID_INPUT` |
| A very long path (100,000 characters) | `INVALID_INPUT` without a slow match |
| `user:password@` in the address with a wrong path | `INVALID_INPUT`; the message holds no credentials |
| A non-string or a `URL` object as the address | The existing C2b behaviour |

## Acceptance criteria

Each row has a test on Node and Bun. The fake server sees no connection for a refused address. No message echoes the path, query, fragment or credentials. Planted fault: remove the path check; the page-address test fails.

## Tests

At least 12 cases in `packages/node/test/endpoint.test.ts`.

## Verification

```sh
pnpm --filter @packmein/node exec node --test test/endpoint.test.ts
bun test packages/node/test/endpoint.test.ts
make ci
```

## Docs to update

`packages/node/README.md`, [the ready README](README.md) and plan section 9.4.

## Risks and open questions

- A hosted browser with another path shape cannot use this route until the Workers step says how. The owner accepted that by choosing D99.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

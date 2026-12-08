# C8c: Test the egress policy through the whole route, in real Chrome

| Field | Value |
|---|---|
| ID | `C8c` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.6, 7.1, 8 (gate: "egress tests") and 9.4 (row C8c) |
| Depends on | C8d, C9b |
| ADRs | None |
| Branch | `test/c8c-egress-tests` |
| PR title | `test(node): prove the egress policy blocks private addresses on every path` |
| Size | M (planned 350 lines of tests, plus the fixtures; if the matrix of C8a is large, split by request type) |
| PR | — |

> **Decided 2026-12-05 (D35, D36, D47, D48):** design P is built (D35). Add a case for each decision: a metadata address is refused with `allowPrivateNetwork` on and its control passes for a private fixture address (D47); a restricted port fails in Chrome without a request reaching the proxy (D48); a supplied Chrome with `allowPrivateNetwork: false` and no reachable proxy raises `UNSUPPORTED_OPTION` (D36).
>
> **C8a result (2026-12-05), accepted by the owner (D35):** the case list is the table of the [C8a result](../../research/capture-engine/egress-policy.md) (42 network cases, plus the address forms). Residual or open cases to mark `todo`: WebRTC UDP on a supplied Chrome, hints (silent even in the control), and `chrome:`/`file:` navigation (a driver check, not a proxy one). Cases that raise no Chrome event in at least one design and need the proxy log: WebSocket, TURN over TCP, `loadNetworkResource`, `<a ping>`. Use a distinct name or port per case, and let the checked mode's connector reach loopback so a policy miss shows as a reached target. Include the rebinding planted fault (look the name up twice), which reached the target in the spike.

## Goal

Prove, through `capture()` and in real Chrome, that the policy of C8b and C8d holds for every path on the list of C8a, with a planted fault for each rule, and list what it cannot block. This is the "egress tests" part of the step gate, and the todo that [H1](H1-real-page-runner.md) and [H2](H2-scheduled-real-page-runs.md) wait for before a real Chrome reaches the public internet from CI.

## Context

- Plan section 5.6 and section 8: "Fixtures on Node 24, 26 and Bun with nested cross-origin frames; egress tests; ...". Plan section 7.1: "Hand-written correct files must pass every gate. Each planted fault must fail its gate." That rule applies here: each test has a planted fault.
- [C8a](../done/C8a-egress-policy-research.md): the case list and the residual cases. [C8b](../done/C8b-egress-proxy.md) and [C8d](../ongoing/C8d-egress-proxy-and-launcher.md): the policy and the proxy. [C9b](C9b-node-capture.md): `capture()`.
- `packages/harness/src/sinkhole.ts`: records connections that the page tried and nobody allowed. The target server for these tests is a plain loopback server that records every connection it receives. It stands for a private address; if it ever receives a connection under a blocking policy, the test fails.
- No test here reaches a public host or a real private network. The resolver and connector are injected: a name such as `public.test` resolves to an unreserved public address (the test names one and says why it is not in the block table; it never receives a real connection because the connector reroutes it), and the injected connector routes that address to the fixture server on loopback. `rebind.test` flips its answer. So the allowed cases pass under the policy, not under `allowPrivateNetwork: true`.

## Scope

**In scope:** the matrix as tests through `capture(url, options)` on Node and Bun; one test per case in the C8a table; the planted-fault checks; `BLOCKED_ADDRESS` and `blocked` report entries; `allowPrivateNetwork: true` as the control that proves the target server can be reached; the CI wiring so that these tests run in `make ci`.

**Out of scope:** public-internet checks (owner's yes needed, and none is proposed); Workers and Browser Run; robots; the packer (it makes no requests).

## Target files

| File | Change |
|---|---|
| `packages/harness/test/egress-matrix.test.ts` | (new) one test per case |
| `packages/harness/test/egress-helpers.ts` | (new) the target server, the injected resolver, the page builders |
| `packages/harness/fixtures/egress/` | (new) pages that try each path; `fixture.json` gives the `chrome` expectation as the blocked resources and losses |
| `docs/agents/commands.md` | the test's name and run time |
| `docs/research/capture-engine/egress-policy.md` | a "Built and tested" section linking the tests, if the page exists |

## Steps

- [ ] Start the target server on a loopback port; give `capture()` an injected resolver through the node package's test seam (an option that is not part of the public surface and not exported through `index.ts`; see the risks).
- [ ] For each case in C8a's table, write the page and the assertion: the target server saw zero connections; the report shows the right `blocked` entry or `BLOCKED_ADDRESS`; the file is still verified.
- [ ] Cases: every row of the C8a result table, adapted to what C8a found. Do not repeat the list here, so the two cannot drift apart.
- [ ] Control for each family: the same page with `allowPrivateNetwork: true` reaches the target server. A test that cannot fail proves nothing.
- [ ] Planted faults, each in its own test through the parameters that C8b and C8d made injectable (no environment variable): make the classifier accept `127.0.0.0/8`; make `resolveChecked` filter instead of refuse; skip the proxy flags; bypass the proxy for workers. Each must fail the matching case.
- [ ] Record what the run saw of Chrome's own traffic (refused destinations that no page asked for) and list them in the test output.
- [ ] Put the matrix in the default test run if it takes under two minutes; otherwise in a named file that `make test` still runs and note the time in `commands.md`.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| Each C8a case, policy on | Target server sees no connection; report or error is as the case says |
| Each C8a case, `allowPrivateNetwork: true` | Target server sees the connection (the control) |
| A redirect from an allowed fixture host to the target | The hop is refused; the capture reports `BLOCKED_ADDRESS` if it was the document, or a `blocked` resource otherwise |
| A page with one blocked image and ten good resources | `status: 'partial'`, one `blocked` entry, ten embedded |
| A frame that points at a blocked address | `frame-unreadable` and a `blocked` entry; the other frames are captured |
| A WebSocket to the target | Refused; the target sees no handshake |
| The name flips from public to private between check and use | Cannot connect to the private address (connect-to-checked) |
| A service worker page | Documented outcome from C8a; if the worker can fetch, it is a residual case and the test says so |
| Every test on Bun | Same result as on Node, or the difference is listed in the Bun section of the test |
| A residual case from C8a that the policy cannot block | A test marked `todo` with the reason, and the case named in `packages/node/README.md` |

## Acceptance criteria

Every case in the matrix has a test that passes with the policy on and a control that reaches the target with it off. Each planted fault turns its test red. The residual cases are in the README and the plan. `H1` and `H2` can list this todo in `Depends on`.

## Tests

The matrix is the test: at least 30 cases, at least 4 planted-fault checks. They run in CI on Linux and locally on macOS.

## Verification

```sh
node --test packages/harness/test/egress-matrix.test.ts
bun test packages/harness/test/egress-matrix.test.ts
make ci
```

## Docs to update

`packages/node/README.md` (what is blocked, what is not), `docs/agents/commands.md`, plan section 5.6 (replace "proposed" wording with the tested claim and its limits), plan section 9.4.

## Risks and open questions

- **A test seam in a security feature.** An injected resolver is a hole if the product exposes it. C8d decides the design: the policy pieces are parameters of an internal function. The harness reaches it through an export path that the publish check does not ship. The reviewer decides if that is enough.
- **Linux differs from macOS.** CI runs Ubuntu. A case that passes locally may differ there (IPv6 handling, `localhost` resolution). The CI run is the evidence.
- **Not covered here.** IPv6-only networks, a user's VPN, and a host that sits behind its own corporate proxy.
- **Time.** If the matrix takes over about two minutes, it moves behind its own `make` target and CI step (CI changes need care; one job, no new secrets).

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

# B8b: Give the slow core spool tests a 30 s timeout

> **Decided 2026-12-06 (D135).** The owner chose 'Yes, small todo (Recommended)'. Bun's default of 5 s per test failed three core spool tests under load in C5a's full run (Node passed 1602 tests; Bun had 3 timeouts).

| Field | Value |
|---|---|
| ID | `B8b` |
| Status | `ready` |
| Plan | [packmein v1](../../plans/packmein-v1.md), section 9.2 (row 8, follow-up); decision D135 |
| Depends on | B12a |
| ADRs | None |
| Branch | `test/b8b-longer-timeout-for-slow-core-spool-tests` |
| PR title | `test(core): give the slow spool tests a 30 s timeout` |
| Size | S (under 30 changed lines, tests only) |
| PR | — |

## Goal

Stop three core tests from failing under load on Bun. Each hashes or spools about 200 MiB, which takes longer than Bun's 5 s per-test default on a busy machine. Each test gets an explicit timeout of 30 s on Bun and on Node. No behaviour changes.

## Context

- [C5a's record](../done/C5a-cdp-capture-driver.md), `make ci` line: GitHub's code job passed, and the local Bun run had 3 timeouts under load.
- The tests, found with `grep -rn` on their names:
  - `a caller can raise limits.totalBytes above the default` in `packages/core/test/pack-limits.test.ts`;
  - `200 MiB in 800 pieces matches node:crypto` in `packages/core/test/sha256.test.ts`;
  - `a resource of 200 MiB in 800 chunks, with limits.resourceBytes raised, is spooled and written in bounded pieces` in `packages/core/test/pack.test.ts`.
- `make test` runs the same files with `node --test` and with `bun test`.

## Scope

**In scope:** an explicit 30 s timeout on those three tests, in the form that both runners honour; a check with `grep` that no other core test needs one.

**Out of scope:** making the tests faster, changing `limits`, any other package, a global timeout.

## Target files

| File | Change |
|---|---|
| `packages/core/test/pack-limits.test.ts` | timeout on the `totalBytes` test |
| `packages/core/test/sha256.test.ts` | timeout on the 800-piece test |
| `packages/core/test/pack.test.ts` | timeout on the 800-chunk `resourceBytes` test |

## Steps

- [ ] Find the three tests with `grep -rn` on the names above, and read each.
- [ ] Add `{ timeout: 30_000 }` as the options argument of each `test(...)` call, if both `node --test` and `bun test` honour it. If Bun ignores the option, use the form that Bun documents (for example a third argument) and keep Node's form working. Record which form was used.
- [ ] Check that the timeout holds: run each file on Bun with a test body that sleeps 6 s (a throwaway edit, not committed), and see it pass.
- [ ] Run `node --test` and `bun test` on the three files.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A test that takes 6 s on Bun | Passes, where the default fails it |
| A test that hangs | Still fails, at 30 s on both runners |
| The other tests in the same files | Keep their default timeout |

## Acceptance criteria

The three tests carry a 30 s timeout under Node and Bun. No assertion or limit changes. `make test` passes on both runners.

## Tests

No new tests. The three existing tests are the subject, and the throwaway 6 s check in the steps shows that the timeout takes effect on Bun.

## Verification

```sh
node --test packages/core/test/pack-limits.test.ts packages/core/test/sha256.test.ts packages/core/test/pack.test.ts
bun test packages/core/test/pack-limits.test.ts packages/core/test/sha256.test.ts packages/core/test/pack.test.ts
make test
```

## Docs to update

None.

## Risks and open questions

- **The option may differ by runner.** If Node and Bun need different forms, keep both working and say so in the record.
- **30 s may not be enough** on a very loaded machine. It is the owner's figure (D135); if a test still times out, report it before raising it.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

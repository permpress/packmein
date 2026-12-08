# C9a: Spool large pages to disk and write output files only after verification

> **Decided 2026-12-05 (D77).** The owner chose '4 GiB (Recommended)': the default spool bound (`maxBytes`) is 4 GiB.

> **Owner decision first.** `scripts/check-package-direction.mjs` lets `@packmein/node` import only `@packmein/cdp`. These todos assume the proposal in [C1a](../done/C1a-cdp-client.md): `cdp` re-exports the core names that `node` and `cli` need. If the owner prefers a core line in the `node` row of plan section 6, change this todo before claiming it.

| Field | Value |
|---|---|
| ID | `C9a` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.2, 5.1, 9.1 (E4, D18, D26) and 9.4 (row C9a) |
| Depends on | C2a |
| ADRs | None |
| Branch | `feat/c9a-node-spool-and-sinks` |
| PR title | `feat(node): add a file spool and file and stream sinks for packed output` |
| Size | M (planned 300 lines with tests) |
| PR | [#116](https://github.com/permpress/packmein/pull/116) |

## Goal

Give the Node and Bun route the two storage pieces core leaves to the host. One is a `Spool` that keeps resource bytes on disk, so that a 200 MiB page does not live in memory. The other is `Sink`s that receive the packed file only after verification, as a file (written atomically) or as a stream (standard output).

## Context

- `packages/core/src/spool.ts`: the `Spool` and `Sink` interfaces and `memorySpool()`; `pack` "gets output only after verification passed" and says a failed sink leaves incomplete bytes the caller must discard. Plan section 5.2: "A caller that streams output receives it only after verification."
- [E4](../../research/capture-engine/large-page-memory.md): the spooling packer reached 200 MiB of output, "pack in memory is the shape to avoid", chunks of 256 KiB raw in the design. Decision D26: the spool is bounded only by `resourceBytes` for each resource and the ceiling of 100,000 items (about 24 GiB of chunks), so a host that spools must bound it itself. Decision D18.
- [C6a](../done/C6a-cdp-bytes-at-load.md): the eager read budget of 1 GiB is a proposal that this spool must be able to enforce.
- C2a and [C8d](../ongoing/C8d-egress-proxy-and-launcher.md) own the temporary folders of a capture; the spool lives in a folder of its own with mode 0700.

## Scope

**In scope:** `fileSpool(directory, limits)`; `fileSink(path)` (writes to a temporary file in the same folder and renames on success); `streamSink(writable)` for standard output; a total-bytes limit for the spool that the host sets; cleanup on success, failure and abort.

**Out of scope:** the capture function that uses them (C9b); the CLI flags (C11); object storage for Workers.

## Target files

| File | Change |
|---|---|
| `packages/node/src/spool.ts` | (new) `fileSpool` |
| `packages/node/src/sinks.ts` | (new) `fileSink`, `streamSink` |
| `packages/node/src/index.ts` | exports |
| `packages/node/test/spool.test.ts`, `sinks.test.ts` | (new) |
| `docs/agents/layout.md`, `packages/node/README.md` | the new modules |

## Steps

- [ ] Read `Spool` and `Sink` in core. Implement `fileSpool(directory, { maxBytes })` with the same contract as `memorySpool`. A write past `maxBytes` throws `INVALID_INPUT` naming the limit; the host's own budget is not the same as `limits.totalBytes` (D26).
- [ ] The spool's folder is made with `mkdtemp` under the capture's temporary root, mode 0700; files are created with mode 0600. `release()` removes everything and is safe to call twice.
- [ ] `fileSink(path)`: refuse an existing directory; write to `<path>.<random>.partial` in the same folder; on a successful `close` rename it over `path`; on `discard` or error remove the partial file. An existing `path` is replaced only after success. Never follow a symbolic link at the final path (use `O_NOFOLLOW` semantics: check with `lstat`, then rename, which replaces the link rather than writing through it).
- [ ] `streamSink(writable)`: respect back-pressure (wait for `drain`); `discard` cannot unsend bytes, so `pack` only calls `write` after verification (confirmed in core's tests); a closed pipe (`EPIPE`) rejects with the error and stops.
- [ ] Copy core's spool contract cases into node's tests and run them against `fileSpool` (node may not depend on core, even for tests).
- [ ] Tests for limits, cleanup after errors and after an abort, and for the sinks.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| A resource written in 3 chunks and read back | Bytes equal; order kept |
| A write that would pass `maxBytes` | `INVALID_INPUT` naming the limit; the spool stays usable for release |
| `release()` twice, or after an error | No error; the folder is gone |
| The process aborts mid-write | The folder is removed by the capture's cleanup; a leftover is the OS's temporary folder, mode 0700 |
| `fileSink` to a path in a missing folder | Clear error; nothing created |
| `fileSink` to a path that is a directory | Refused |
| `fileSink` to a path that is a symbolic link to a file elsewhere | The link is replaced by the new file; the target is untouched |
| Verification fails (the sink is never written) | No file and no partial file at the path |
| The disk is full during a write | The partial file is removed; the error names the path, not its contents |
| `streamSink` and a slow reader | Memory stays flat (back-pressure) |
| `streamSink` and a closed pipe | Rejects; no unhandled error event |
| A 200 MiB page | Spool on disk; Node's peak resident size stays below the E4 figure for the "pack" shape (recorded, not asserted to the megabyte) |

## Acceptance criteria

The `fileSpool` passes every contract test of `memorySpool`. A 200 MiB packed page runs through `pack` with the file spool and file sink on Node and on Bun, and leaves one output file and no temporary folder. A planted verification failure leaves no file.

## Tests

At least 12 cases above; the large run is one case that takes under one minute on a laptop (record the time). Planted fault: write the output file before verification, and show that the "no file on failed verification" test fails.

## Verification

```sh
pnpm --filter @packmein/node exec node --test test/spool.test.ts test/sinks.test.ts
bun test packages/node/test/spool.test.ts packages/node/test/sinks.test.ts
make ci
```

## Docs to update

`packages/node/README.md`, `docs/agents/layout.md`, plan section 9.4.

## Risks and open questions

- **Spool bound: decided (D77).** The default for `maxBytes` is 4 GiB, so a page can use `totalBytes` times a few, but not 24 GiB. D26 makes the bound the host's call, and a caller may set another number.
- **Temporary folder location.** Under the system's temporary folder by default. A page of 200 MiB may fill a small `tmpfs`. The README says how to choose the folder; no option is added yet.
- **Atomic rename across file systems.** The partial file is in the target folder, so rename is atomic. A target on a network share is unmeasured.

## Definition of done

- [ ] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [ ] Follows the applicable guidelines
- [ ] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [ ] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [ ] Prose drafted with `/writing` and reviewed with `/writing-review`
- [ ] `make check` and `make test` green
- [ ] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-07)

### What was built

- `fileSpool(directory, { maxBytes })` makes a folder with `mkdtemp` under `directory` (mode 0700) and keeps each resource in one file of mode 0600. A handle is a key in a map and never a file name. It remembers each chunk's length, so a read gives back the chunks as they were written. `maxBytes` bounds the bytes held at once, and `discard` gives bytes back. The default is 4 GiB (D77).
- `fileSink(path)` refuses a missing folder and a directory before any capture work starts. It makes `<path>.<random>.partial` at the first write, and `close()` syncs it and renames it over `path`. `discard()` removes the partial file. A failed write removes it as well and raises an error that names the path.
- `streamSink(writable)` finishes each write when the stream has taken the bytes. It keeps one error listener until `detach()` and fails every write after the first failure. It never ends the stream.
- `FileSink` adds `close` and `discard` to core's `Sink`, which has only `write`.
- `test/spool-pack.test.ts` packs a page of eight 24 MiB images (output 268 MB) through `pack` with the file spool and the file sink. A second case plants a verifier failure.

### Measured

The 200 MiB run was measured on a laptop (macOS). On Node 24.19 it took 8 to 19 s, depending on load, and peaked at about 145 MiB resident. On Bun 1.4.4 it took 47 s and peaked at 42 MiB. E4 gives no figure that fits this run, so none is asserted. The run leaves one output file and no spool folder.

### Deviations

- `fileSpool` is `async` and returns a promise, because the folder is made when the spool is made. The todo does not say.
- Failures of the file system, such as a full disk, are `INVALID_INPUT` with the path in the message. The plan has no code for them. See the question below.
- `streamSink` waits for each write's callback, not for `drain`. Waiting on the callback also reports any error from that write. It keeps an error listener until `detach()`, which the todo does not mention.
- `fileSpool` counts a chunk's bytes before it writes, so concurrent writes cannot pass `maxBytes`; `release()` waits for writes in flight and may be called again after it failed.
- The planted-fault check ("write the output file before verification") was not run as a mutation. The refused-page case would fail then, because the sink opens its file at the first write and the verifier runs first.

### Open

- `close()` syncs the file but not its folder, so a crash just after the rename can lose the new name. A name near 255 bytes can fail at the first write, not when the sink is made.
- A short write is handled by a loop that no test reaches, because a stub file handle would test the stub.
- The spool does not stop a page that fills a small `tmpfs`; the README says how to choose the folder.
- A target on a network share is not measured, as the todo says.

### Questions for the owner

1. Which error code should a file-system failure of the spool or a sink carry? Today it is `INVALID_INPUT`.

### Reviews

- Opus round 1 found 2 high and 4 medium or low problems (an abort could leave the spool folder, a short write could commit a truncated file, a listener leak, accounting during a discard, a concurrent first write, a link to a directory). All are fixed. Round 2 and the readability review are in the commit messages.
- Prose: reviewed by a fresh subagent with `writing-review`; its findings are fixed.

### Checks

Locally: `pnpm run check-code`, the node suite on Node and Bun. The sharded GitHub run is the gate. No changeset (D23).

# Layout

One line per top-level path.

| Path | What it holds |
|---|---|
| `packages/` | One folder per package, each with `src/` and `test/`; today `core`, `browser`, `cdp` and `harness` |
| `packages/core/` | `@packmein/core`: records, options, the packer and the serializer. Limits and their defaults are in `src/limits.ts` (`DEFAULT_RESOURCE_BYTES`, `DEFAULT_TOTAL_BYTES`, `DEFAULT_FRAME_DEPTH`; `totalBytes` bounds embedded bytes only, D26). Every loss code is classified in one table, `LOSS_DROPS_CONTENT` in `src/losses.ts`, and `pack` sets a report's `status` from it (D27): add a code to `LOSS_CODES` and the typecheck fails until you classify it. A drop that the safety rules require uses a `-by-policy` code and keeps the file `complete`; a drop of page content uses the plain code and makes it `partial` (D32; the table of drop sites is in the plan, section 4). `state-dropped` counts as content until the forms and element-state todo writes state (D33): that todo flips its entry in `LOSS_DROPS_CONTENT` to `false` and reports only what `formText: false` leaves out. |
| `packages/browser/` | `@packmein/browser`, private until the owner agrees to publish it: `walk` copies a live page into records through DOM getters that `install` saved (`getters.ts`, `install.ts`, `frame-check.ts` for the late comparison), `snapshot` packs and verifies them, `parseTree` reads a page's tree with the browser's `DOMParser` (one self-contained function, so Chrome can run its source) and `verifyBytes` judges it with core's `matchTrees`. `scripts/bundle.mjs` builds `INSTALL_SCRIPT` and `INJECTED_SCRIPT` with esbuild into `src/generated/injected.ts`, which is committed and which `pnpm --filter @packmein/browser bundle` rewrites. It depends on `@packmein/core` only; `src/` may use DOM types, and the declarations of `walk`, `snapshot` and the hooks in `dist/` name some |
| `packages/cdp/` | `@packmein/cdp`, private: `CdpClient` speaks the DevTools protocol over a `CdpConnection` that the caller supplies (ids, replies, events, flat sessions, per-command timeout, abort, `closed`). Everything from the browser side is untrusted: bad JSON, a message over `maxMessageChars` or a non-object closes the client with `CdpError('protocol')`. `src/reexports.ts` holds the core names that `node` and `cli` use, since the package table gives them no core line (owner decision pending). Tests use `test/fake-connection.ts`; no Chrome |
| `packages/harness/` | Private test tooling, never published; it may depend on any package, and none may depend on it. Each folder in `fixtures/` holds pages and a `fixture.json` of expectations; a fixture may hold a hand-written `saved.html` that passes every score; `files/` holds hand-written saved files, correct and faulty, for the static scan and the offline check. `src/` also opens saved files offline, in an installed Chrome or in Firefox and WebKit through `playwright-core` (`open-offline-engines.ts`), and fixture pages live in Chrome, reads the text it shows (`reference.ts`), follows frames in other processes and service workers (`frames.ts`), reads the images, fonts and style it shows (`resources.ts`, `resource-reads.ts`), reads where its boxes are (`boxes.ts`, over the documents of `page-documents.ts`) the pixels it draws (`pixels.ts`, `png.ts`), the state it holds (`state.ts`) and what it costs in size, time and memory (`cost.ts`), and scores a saved file against it (`compare.ts`, `thresholds.ts`). `in-chrome.ts` keeps one sealed Chrome and page open for many evaluations (`openChromeSession`, `evaluateInChrome`) and offers `chromeVerify`, a verifier that parses in that Chrome. `test/hostile*.ts` hold the hostile cases of E2 and E8 as data (`hostile-build.ts` builds records, `hostile-cases*.ts` and `hostile-bad-files.ts` hold the cases, `hostile-tamper.ts` the token attacks, `hostile-run.ts` the pipeline, `hostile-referee.ts` the three offline openings) and `hostile.test.ts` runs them. `hostile-generate.ts` draws seeded random pages, `hostile-oracle.ts` judges what a released file holds, `hostile-shrink.ts` shrinks a failing page, `hostile-fuzz-run.ts` runs one page and `hostile-fuzz.test.ts` runs the seeds and the calibration |
| `.changeset/` | Changesets configuration and the pending changeset files; `config.json` makes every `@packmein` package share one version |
| `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tsconfig.base.json`, `biome.json`, `knip.json` | Workspace, compiler and lint configuration |
| `.nvmrc`, `.bun-version` | Pinned tool versions |
| `docs/` | Everything written down; see [docs/README.md](../README.md) |
| `scripts/` | Repo tooling: todo board, doc-index, fact-log, toolchain, core-reference, license, package-direction and publishable-package checks and the helpers they share, the release script (`release.mjs`), license exceptions, tests, worktree helpers |
| `.github/` | Workflows, dependabot, PR and issue templates |
| `.agents/skills/` | Skills; `.claude/skills` symlinks here |
| `.claude/` | Shared agent permission settings and the skills symlink |
| `AGENTS.md`, `CLAUDE.md` | Agent rules; `CLAUDE.md` is a symlink |
| `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `LICENSE` | Project front matter; MIT license |
| `Makefile` | Task entry point |
| `.editorconfig`, `.gitattributes`, `.gitignore`, `.jscpd.json` | Editor, Git and duplication-check configuration |
| `.env.example` | Environment variables the code reads (none yet) |

## One home per concept

- One home per concept: search before writing a helper or a doc.
- A new top-level folder needs a row here and, if it is a design choice, an ADR.

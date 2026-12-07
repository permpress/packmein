# B10: Walk a live page into records and inject the bundle

| Field | Value |
|---|---|
| ID | `B10` |
| Status | `done` |
| Plan | [packmein v1](../../plans/packmein-v1.md), sections 5.1, 5.3, 6, 7 and 9.2 (row 10) |
| Depends on | B9c, B9d, B9e |
| ADRs | [0004](../../decisions/0004-split-packages-under-packmein-scope.md) |
| Branch | `feat/b10-page-walker-and-bundle` |
| PR title | `feat(browser): walk a page into records and build the injected bundle` |
| Size | M to L (planned 350 to 400 lines for the walker and the bundle, plus about 200 for install, the frame check and the core names; split the core names and `frame-check.ts` into their own pull request if the total passes 600) |
| PR | — |

## Goal

Make the first fixture pass end to end. The walker reads the live `text` fixture in one synchronous copy and emits records; the packer and the browser verifier turn them into a file; that file scores the same as the fixture's hand-written `saved.html` on every harness measure and passes the offline check. The same code is built into one script that a host can inject into a page.

## Context

- Plan section 5.1: one synchronous copy of live state; hooks the host supplies; closed shadow roots resolved before the copy. Section 5.3: `snapshot(document, options)` in `@packmein/browser`, and the option table (what a page cannot do).
- Plan section 6: the injected script is "esbuild bundle in a generated string module"; rolldown is the alternative.
- [B8](B8-record-and-report-types.md), [B9c](../done/B9c-spooling-packer.md), [B9d](../done/B9d-browser-verifier.md): the types, the packer and the verifier. B9d created the private `@packmein/browser` package and `evaluateInChrome`.
- [E2 result](../../research/capture-engine/hostile-round-trip.md): "Read the DOM through saved prototype getters" (controls named like DOM properties made the first version drop a whole form); the serializer cannot see a closed shadow root from page script; page code that replaces built-in functions before the serializer runs was not tested there. [E10](../done/E10-clean-getters.md) tested it, and the owner decided from it (D22, below).
- `packages/harness/fixtures/text/` (`page.html`, `saved.html`, `fixture.json`), `src/compare.ts`, `src/thresholds.ts`, `src/reference.ts`, `src/boxes.ts`, `src/pixels.ts`, `src/state.ts`, `src/resources.ts`, `src/cost.ts`: the measures. Nothing here changes them.

## Scope

**In scope:** `walk` for documents, elements, text and attributes of the light tree; `snapshot`; the option check of the page route; the bundle and its build; the hook types that need a DOM type; the first end-to-end test.

**Out of scope, one todo each in row 11 (now written: B11a to B18 and the research todos E11 and E12, in [plan 9.4](../../plans/packmein-v1.md)):** CSS rewriting and computed styles (the styles todo; until then every `style` element and attribute is dropped with the loss `style-dropped`, D24); resources and their fetching (`fetchResource` hook); open and closed shadow trees (the `closedShadowRoot` hook is only typed here); form and canvas state and secrets; frames (`captureFrame` hook is only typed here; [B14](B14-frames.md) built it); scrolling; lazy content.

## The owner's decisions that shape this todo

On 2026-12-05 the owner chose 'Early hook + frozen object' for E10 (plan decision D22). The walker reads the page through getters saved before page scripts run, behind one frozen object. On the Chrome route the walk also runs in an isolated world with the saved getters. For late injection (a script tag or bookmarklet) the limit is accepted and reported with the loss `getters-replaced`, a `getters` report field (`early`, `isolated`, `late-unflagged`, `late-flagged`) and a `frame-unavailable` flag. The pristine frame is not a source of truth.

The same day the owner chose 'Drop CSS with a loss for now' (D24): the walker records `style` elements and attributes as written, the serializer drops them (B9a), and the report carries `style-dropped`. The owner also chose 'One set now, per route later' for limits (D25): the E4 numbers apply on every route as the default, and the Chrome step overrides them. Frame depth defaults to 8, in [B9b](B9b-serializer-shadow-and-frames.md).

## Target files

| File | Change |
|---|---|
| `packages/browser/src/getters.ts` | (new) `saveGetters` and the saved functions; no side effect on import |
| `packages/browser/src/install.ts` | (new) `install(mode)`: calls `saveGetters`, runs the late checks; no side effect on import |
| `packages/browser/src/install-entry.ts` | (new) entry of `INSTALL_SCRIPT`: calls `install` and defines the frozen hook object |
| `packages/browser/src/walk.ts` | (new) `walk`, reading only through the getters of `getters.ts` |
| `packages/browser/src/frame-check.ts` | (new) the late frame comparison and the `frame-unavailable` flag |
| `packages/core/src/report.ts`, `index.ts` | `getters` and `flags` on `Report`, `getters-replaced` in `LOSS_CODES`, see "Changes B10 needs in core" |
| `packages/core/src/pack.ts` (B9c) | `pack` accepts `getters` and `flags` and copies them into the report |
| `packages/harness/src/in-chrome.ts` | `InChromeOptions` gains `earlyScripts`, `world` and the true-tree reader (B9d's `evaluateInChrome`) |
| `packages/core/test/report.test.ts` | (new or extended) the new report names |
| `packages/browser/src/snapshot.ts` | (new) `snapshot`, `unsupportedInPage` |
| `packages/browser/src/hooks.ts` | (new) the DOM-typed hooks |
| `packages/browser/src/inject.ts` | (new) entry of the run script: reads the frozen hook object and calls `walk` and `snapshot` |
| `packages/browser/scripts/bundle.mjs` | (new) builds the bundle string with esbuild |
| `packages/browser/src/generated/injected.ts` | (new, generated, committed) `export const INSTALL_SCRIPT: string` and `export const INJECTED_SCRIPT: string` |
| `packages/browser/src/index.ts` | re-export `walk`, `snapshot`, `INSTALL_SCRIPT`, `INJECTED_SCRIPT` and the hook types |
| `packages/browser/package.json` | `devDependencies: { "esbuild": "<exact version, at least 7 days old>" }`; script `bundle` |
| `packages/browser/test/bundle.test.ts`, `unsupported.test.ts` | (new) the committed bundle equals a fresh build; the option check |
| `packages/harness/test/snapshot-text.test.ts` | (new) the first end-to-end test |
| `knip.json` | add `packages/browser/src/install.ts`, `packages/browser/src/inject.ts` and `packages/browser/scripts/bundle.mjs` to the entry files (esbuild's API call is invisible to knip) |
| `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `biome.json`, `.jscpd.json` | as the steps below find necessary |
| `docs/agents/layout.md`, `docs/agents/commands.md`, `packages/browser/README.md` | document the package, the bundle script and the end-to-end test |

## The exported names

Shapes are proposals.

```ts
// walk.ts
export interface WalkOptions { limits?: CaptureOptions['limits'] }
export interface WalkResult { records: CaptureRecord[]; losses: Loss[]; getters: GettersSource; flags: ReportFlag[] }
/** One synchronous copy; returns records in the order B8 documents. Never awaits, never mutates. */
export function walk(document: Document, options?: WalkOptions): WalkResult

// snapshot.ts
export interface SnapshotResult { bytes: Uint8Array; report: Report }
export function snapshot(document: Document, options?: CaptureOptions): Promise<SnapshotResult>
export function unsupportedInPage(options: CaptureOptions): string[]   // names of options a page cannot honor

// hooks.ts: the hooks of plan section 5.1 that need a DOM type; the other two are in core (B8)
export type ClosedShadowRootOf = (host: Element) => ShadowRoot | null     // synchronous: resolved before the copy
export type ElementToImage = (element: Element) => Promise<{ mediaType: string; chunks: AsyncIterable<Uint8Array> } | undefined>
export interface SnapshotHooks extends CaptureHooks { closedShadowRoot?: ClosedShadowRootOf; elementImage?: ElementToImage }

// install.ts exports install(mode): it saves the getters, defines nothing on import, and returns the
// saved functions, the mode and the flags. INSTALL_SCRIPT is a thin entry, install-entry.ts, that calls
// install and stores the result as one frozen object on one non-writable, non-configurable window
// property. The host prepends two constants to INSTALL_SCRIPT: the mode and a random name for the
// property (a fixed name can be found). An in-page caller prepends nothing: snapshot calls install('late').
// INJECTED_SCRIPT (inject.ts) is an expression whose value is the Injected object below. It takes the
// saved functions from the frozen object by name, or from install('late') when none exists.
interface Injected {
  walk(optionsJson: string): WalkResult
  run(optionsJson: string): Promise<{ chunks: string[]; report: Report }>   // output as base64 chunks of at most 8 MiB raw
}
// Modes:
//   'new-document': registered in the page's world with Page.addScriptToEvaluateOnNewDocument; getters 'early'.
//   'isolated-world': registered with a worldName, so it runs in an isolated world; getters 'isolated', which wins if both apply.
//   'late': runs the checks of "Late injection"; getters 'late-unflagged' or 'late-flagged'.
```

The hooks are types only in this todo. `snapshot` takes no hooks yet, because a parameter that nothing reads would be an option that is ignored. The first todo that uses a hook adds it to `snapshot` and to `walk`. Knip sees the types through `src/index.ts`; `types.test.ts`-style `satisfies` lines in `unsupported.test.ts` exercise them.

## What `walk` does

- Reads `document.documentElement` and below in document order. Ids count from 1 per frame; the document is 0. Emits one `frame` record (`frame: 0`, `url: document.URL`, `compatMode` mapped from `document.compatMode`), then `nodes` records of at most `RECORD_LIMITS.opsPerBatch` operations.
- Element: `namespace` from `namespaceURI` (`html`, `svg`, `math`; any other namespace throws `INVALID_INPUT`), `name` as `localName`, every attribute in order as `{ name, namespace?, value }` with the raw value. The walker judges nothing; the serializer applies the rules, so one place holds them. One exception, so that relative links survive (plan 5.7: ordinary links stay): for `href` on `a` and `area`, the value is the resolved address from the saved `HTMLAnchorElement` or `HTMLAreaElement` `href` getter, except that a raw value starting with `#` is kept as written, so fragment links stay fragments.
- A host with an open shadow root (`shadowRoot` not null) is recorded without it and adds the loss `shadow-root-dropped` (append the code to `LOSS_CODES`), so the report is not `complete` while content is missing. Closed roots cannot be seen and are not reported (E2; the hook arrives with the shadow todo).
- Text: `Text` nodes only. Comments, processing instructions and CDATA are skipped. A document whose `contentType` is not `text/html`, or whose root is not `html`, throws `INVALID_INPUT`.
- Limits: more element and text nodes than `limits.nodes ?? RECORD_LIMITS.nodes`, a text over `textLength` or an attribute value over `attributeLength` throws `INVALID_INPUT` naming the limit (D25: the node count and the text length of `RECORD_LIMITS` in core, E4's numbers, on every route).
- Form controls (proposal, until the forms todo): the `value` attribute of every `input`, and the text children of `textarea`, are never recorded. Typed text is not read, and the secrets rules of plan 5.6 for form state are not met yet. The text fixture has no form.
- **Saved getters (D22).** `saveGetters()` is idempotent and reads the property descriptors once. `install.ts` calls it at document start, before page scripts; `snapshot` calls `install('late')` before `walk` if nothing has, so the late checks run first and `walk` itself never mutates (never at module load, because `Node` does not exist in Node or Bun and tests and `smoke` import the package there). It reads the descriptors of `Node.prototype` (`firstChild`, `nextSibling`, `nodeType`), `Element.prototype` (`localName`, `namespaceURI`, `attributes`, `shadowRoot`), `Document.prototype` (`documentElement`, `contentType`, `URL`, `compatMode`), `Attr.prototype` (`name`, `value`, `namespaceURI`), `NamedNodeMap.prototype` (`length`, `item`), `CharacterData.prototype` (`data`) and `HTMLAnchorElement.prototype` and `HTMLAreaElement.prototype` (`href`). It also saves `Reflect.apply`, `Object.create`, `Object.getOwnPropertyDescriptor`, `Object.prototype.hasOwnProperty`, `Function.prototype.toString` and `String.prototype.indexOf`, and keeps every saved function in a closure. The frame check also saves `createElement`, `appendChild`, `remove` and `contentWindow`. [E10](../../research/capture-engine/clean-getters.md) sets these call and storage rules: call only through the saved `Reflect.apply` (not `.call`), keep `walk`'s state in null-prototype objects, read descriptors from own properties only, and use no `for…of`, spread, `push`, `Map`, `JSON` or recursion in the read path. The hook is one frozen object on one non-writable, non-configurable `window` property; E10 showed that an unfrozen object let a page replace its methods.
- **Isolated world.** On the Chrome route the host registers `INSTALL_SCRIPT` with `Page.addScriptToEvaluateOnNewDocument` and a `worldName`, so it runs at document start in an isolated world, and evaluates the run script in that same world. The walk still uses the saved getters, and `getters` is `isolated`. The host finds the world's context through `Runtime.executionContextCreated` and evaluates in it. The shadow todo adds a page-world hook for closed shadow roots, which must run before page code. The in-page route cannot use an isolated world.
- **Late injection.** When `install` runs after page scripts (`mode: 'late'`), it keeps today's late save and adds the checks of E10's option (c). The saved descriptor functions must look native (`Function.prototype.toString` through the saved `indexOf`) and carry the expected name. A frame comparison in `frame-check.ts` reads the tree once more through getters from a fresh `about:blank` frame and compares. A flagged name or a differing tree adds the loss `getters-replaced`, and `getters` is then `late-flagged`. The `detail` lists the flagged names and says that a JavaScript function stands where a native getter was, which a harmless library can also cause. With no flag, `getters` is `late-unflagged`, which is no guarantee. If the page refuses the frame or the read fails, the report gets the flag `frame-unavailable` and `getters` follows the other checks. The frame is a comparison only, never the source of truth. It adds one node, two mutation records and one `load` event to the page, which `packages/browser/README.md` says.
- **`style` is recorded, not judged.** `style` elements and attributes pass through as written; B9a's serializer drops them with `style-dropped` (D24). The walker adds no loss for them.

## `snapshot` and the page route's options

`snapshot(document, options)` checks the signal (`ABORTED` if already aborted), calls `unsupportedInPage` and throws `PackmeinError('UNSUPPORTED_OPTION', names)` when it is not empty, then runs `walk`, then `pack` (B9c, passing the walker's `losses` as `losses` and its `getters` and `flags` as `getters` and `flags`) with `verify: verifyBytes` (B9d), a sink that collects bytes, and `route: 'page'`. It returns the collected bytes and the report. `unsupportedInPage` follows the plan's table, and where the table is silent it follows the rule "a route raises `UNSUPPORTED_OPTION` rather than ignoring an option". **The entries marked proposal are ours:**

| Option | In a page |
|---|---|
| `javascript: false` | Unsupported (plan) |
| `cookies: 'off'`, `{ file }`, `{ profile }` | Unsupported (plan) |
| `cookies: 'isolated'` given explicitly | Unsupported (proposal: a page uses its own cookies; only leaving it out is honest) |
| `scroll: true` | Unsupported in this todo (the plan allows it as an opt-in; scrolling is a later todo) |
| `viewport` | Unsupported (proposal: a page cannot resize itself) |
| `timeouts` | Unsupported (proposal: nothing waits yet) |
| `allowPrivateNetwork: true` | Unsupported (proposal: the page's own network rules apply) |
| `formText: true` | Unsupported until the forms todo reads typed text (it would otherwise be ignored) |
| `media`, `fonts`, `limits`, `signal`, `formText: false` | Accepted |

The injected `run(optionsJson)` parses the JSON (a `signal` cannot cross it), calls `snapshot(document, options)` and returns the bytes as base64 strings of at most 8 MiB raw each (E6: messages up to 31 MiB pass, and chunks of 8 MiB or less are the advice), plus the report.

## The bundle

- `scripts/bundle.mjs` calls esbuild's API twice with `absWorkingDir` set to the package folder (esbuild writes source paths into comments, and the test and the script run from different folders). The entries are `src/install.ts` for `INSTALL_SCRIPT` and `src/inject.ts` for `INJECTED_SCRIPT`. Each imports `./getters.ts`, `./walk.ts` and `./snapshot.ts` directly and **never `index.ts`**, which re-exports the bundle and would embed its previous self. Both use `bundle: true`, `format: 'iife'`, `platform: 'browser'`, `target: 'es2024'`, `minify: false`, `write: false`. The script writes `src/generated/injected.ts` with `export const INSTALL_SCRIPT = <JSON string>` and `export const INJECTED_SCRIPT = <JSON string>` and a header comment saying "generated by scripts/bundle.mjs, do not edit". The bundles contain core and the browser package, nothing from Node.
- The file is **committed**, and `test/bundle.test.ts` runs the build in memory and fails if the committed text differs, as the harness already does for fixture assets (`pnpm --filter @packmein/harness assets`). Committing it avoids a missing file: B9d makes `check-code` build before it typechecks, but a gitignored module would still be absent on a clean clone until `bundle` ran. The `bundle` script rewrites it.
- `packages/browser/package.json` scripts: `"bundle": "node scripts/bundle.mjs"`. `build` stays `tsc`. Biome and jscpd skip `src/generated/` (`biome.json` `files.includes`, `.jscpd.json` `ignore`); knip sees the file through `src/index.ts`.
- **esbuild** is named by the plan and is not yet in the repository. Before adding it: check its license (MIT) and those of its `@esbuild/*` platform packages with `scripts/check-licenses.mjs`, use an exact version at least seven days old (`pnpm-workspace.yaml` enforces this), and run `pnpm install`. Try it without approving any build script first: esbuild takes its binary from an optional `@esbuild/*` package, so its install script may not be needed (unverified). If pnpm 12 blocks the install, read pnpm's current documentation for the setting that approves it and ask the owner before changing `pnpm-workspace.yaml`. If either check fails, the plan's alternative is rolldown; record why in the pull request.

## Changes B10 needs in core

B8's `packages/core/src/report.ts` has `Report` (`status`, `route`, `stopReason`, `url`, `finalUrl`, `capturedAt`, `version`, `resources`, `losses`) and `LOSS_CODES`. It has no field for how the getters were read. B10 makes these changes, with a test each in core:

- Add `'getters-replaced'` to `LOSS_CODES`.
- Add `export const GETTERS_SOURCES = ['early', 'isolated', 'late-unflagged', 'late-flagged'] as const` and `export type GettersSource = (typeof GETTERS_SOURCES)[number]`.
- Add `export const REPORT_FLAGS = ['frame-unavailable'] as const` and `export type ReportFlag = (typeof REPORT_FLAGS)[number]`.
- Add `getters?: GettersSource` and `flags?: readonly ReportFlag[]` to `Report`. Both are optional, so a route that never reads a live page (without a browser) omits them. The comment on `getters` says that `late-unflagged` is no guarantee: a page built to hide its tampering passes the checks.
- Export the four new names from `packages/core/src/index.ts`.
- B9c's `PackOptions` gains `getters?: GettersSource` and `flags?: readonly ReportFlag[]`, and `pack` copies them into the report. The status rule stays: any loss, so `getters-replaced`, gives `partial`.

This changes the published `@packmein/core` surface; no changeset is added (D23).

## Steps

- [x] Add the core changes above, with tests, first.
- [x] Add the dependency, approve its build script if pnpm asks, and see `make ci` still pass with the empty bundle.
- [x] Write `install.ts` (the frozen hook object and the `mode` values) and `getters.ts` and `walk.ts` under the call and storage rules.
- [x] Write `frame-check.ts` and the late checks, with the loss, the `getters` value and the `frame-unavailable` flag.
- [x] Write `hooks.ts`, `snapshot.ts` and `inject.ts`.
- [x] Write `scripts/bundle.mjs` for both scripts, generate the file, and add the Biome and jscpd exclusions.
- [x] Extend `evaluateInChrome` with `earlyScripts` (`Page.addScriptToEvaluateOnNewDocument` before navigation, with an optional `worldName`), `world` (evaluate in the context that the named world created) and a reader for the true tree (`DOM.getDocument` with `pierce`), which the attack-page tests compare with.
- [x] Write the two unit test files.
- [x] Write the end-to-end test below.
- [x] Update the layout, commands and README docs.

## The end-to-end test

`packages/harness/test/snapshot-text.test.ts`, `BROWSER_TEST` options:

1. Start the fixture server; call `evaluateInChrome` (B9d, extended in this todo) with `earlyScripts: [INSTALL_SCRIPT]` registered under a `worldName` and `world` set to that name, so the expressions run in that world; the expressions that load `INJECTED_SCRIPT` and call the hook's `run('{}')`, `url: `${origins[0]}/text/page.html`` and `localOrigins: origins`, so the page is opened in the isolated Chrome that reaches only the fixture origins.
2. Join the base64 chunks into bytes and write them to a temporary file.
3. Assert `checkOffline(file)` returns `[]`.
4. With the harness's own functions, read both the new file and `fixtures/text/saved.html`: text (`readSavedText` against `readLiveText`, `compare`), resources and styles (`readSavedResources`, `compareResources`), boxes, pixels, state, and size. Assert that each score of the new file passes the `FIXTURE_*` thresholds and **equals** the score of the hand-written file.
5. Assert the report: `status: 'complete'`, `route: 'page'` (the Chrome step's own route will set its name; here the bundle runs in an isolated world to test the walker's read path), `resources: []`, and `losses` equal to `routes.page.losses` of `fixture.json` (`[]`), `getters: 'isolated'` and no `flags`.

Further tests (same file or neighbours):

- The hook's `walk` returns an array and not a promise, and the page's HTML and a `MutationObserver` record list are unchanged by it (one synchronous copy that mutates nothing).
- A page script that, after injection, replaces `Node.prototype.firstChild` and an element's own `attributes` property: the walk is unchanged.
- A page with a form control named `id`, `attributes` or `children`: the records still hold the whole form (E2's clobbering case).
- The same hostile pages in E10's corpus that the spike used (at least a handful, one per attack kind: replaced getter, replaced iterator, replaced `Reflect.apply`, replaced hook property) with the early script in the page's world (no `world`): the records equal the tree that the harness reads through `DOM.getDocument`, and `getters` is `early`.
- The same pages with only late injection: a flagged page gives `getters: 'late-flagged'` and the loss `getters-replaced`, status `partial`; a clean page gives `late-unflagged`.

## Edge cases (must be covered)

| Input | Expected |
|---|---|
| Text fixture | Passes as the test above says |
| `snapshot(document, { javascript: false })`, `{ cookies: 'off' }`, `{ scroll: true }`, `{ viewport: … }`, `{ timeouts: {} }` | `UNSUPPORTED_OPTION`, message names each option |
| `snapshot` with an aborted `signal` | `ABORTED`, nothing walked |
| A document with no `body` | Records hold `html` and `head`; the serializer writes an empty body |
| A document served as `text/xml` or with a non-`html` root | `INVALID_INPUT` |
| More nodes than `limits.nodes` (set to 5), and a 1,048,577-unit text node | `INVALID_INPUT` naming the limit; nothing released |
| An element in a namespace other than HTML, SVG or MathML | `INVALID_INPUT` |
| A page that mutates itself in a timer while `run` awaits packing | The records come from one instant: `walk` finishes before any await |
| `<input value="x">` | No `value` attribute in the records |
| `snapshot(document, { formText: true })` | `UNSUPPORTED_OPTION` |
| `a href="other.html"` and `a href="#t"` | Records hold the resolved address, and `#t` as written |
| `import '@packmein/browser'` in Node | No error (getters are saved on the first `walk`) |
| Comments, processing instructions and CDATA | Not in the records |
| `bundle.test.ts` after a source edit with no regenerated file | Fails with the command to run |
| `INJECTED_SCRIPT` evaluated twice in one page | The second run finds the same frozen hook and works without error |
| A page that replaces the hook's property after install | The property is non-writable, so the replacement fails, as does `Object.defineProperty` or `delete`; the walk is unchanged |
| Late injection after a page replaced `Node.prototype.firstChild` with a script function | `getters-replaced` with `nonnative:firstChild` in `detail`, `getters: 'late-flagged'`, status `partial` |
| Late injection where the frame cannot be created (the page refuses it) | Flag `frame-unavailable`; `getters` follows the other checks |
| A page with `<style>` and a `style` attribute | Walker records both; the output has none; the report holds `style-dropped` |

## Acceptance criteria

The text fixture passes every harness measure and the offline check with a file made by the bundle, in the isolated Chrome, with `getters: 'isolated'`. E10's attack pages read the true tree with the early script and are flagged or reported under late injection. The new file's scores equal those of `saved.html`. The bundle is committed and matches a fresh build. `make ci` passes from a clean clone. No rule of the E2 serializer table is applied twice (the walker copies, the serializer judges).

## Tests

Unit tests with no DOM stay in `packages/browser/test` (the bundle test; `unsupportedInPage`, 8 cases) and in `packages/core/test` (the report names). Everything that needs a DOM runs in the harness, because Bun and Node have none and the harness opens Chrome. At least 20 cases in all.

## Verification

```sh
pnpm --filter @packmein/browser bundle
git diff --exit-code packages/browser/src/generated
node --test packages/harness/test/snapshot-text.test.ts
make ci
```

## Docs to update

`docs/agents/layout.md`, `docs/agents/commands.md` (the `bundle` script), `packages/browser/README.md` and `packages/core/README.md` (the new report names), the plan's section 9.2 (the sentence about rows 11 onward) and section 6 if the build tool changes.

## Risks and open questions

- **Pristine DOM getters: decided (D22).** On 2026-12-05 the owner chose 'Early hook + frozen object' after [E10](../done/E10-clean-getters.md) ([results](../../research/capture-engine/clean-getters.md)). The design is in "What `walk` does" and "Changes B10 needs in core". Not tested by E10 and still open here: real libraries and pages, the packer and verifier in a poisoned realm (`pack` uses arrays, `Map`, `JSON` and `TextEncoder` in the same page after `walk`; keeping the records out of the page before packing is a later question), DOM clobbering of the saved getters, injection under CSP, extension worlds, and frames the hook does not cover (`srcdoc`, `document.write`, popups).
- **Whether `late-unflagged` may be `complete`.** Decided 2026-12-05 (D41): it may not. Superseded the same day by D50 for the unflagged case: it stays `complete` and carries the informational loss `getters-unverified`; [B10b](B10b-late-unflagged-reports-partial.md) makes the change. The question as first asked follows. The owner's answer to the getters question sets the field, its values and the loss `getters-replaced`, not this. Our reading: any loss gives `partial`, so a flagged late capture is `partial`, and an unflagged one is `complete` with `getters: 'late-unflagged'`. The owner may correct this.
- **Which options a page honors.** Several rows of the option table are ours (explicit `'isolated'`, `viewport`, `timeouts`, `allowPrivateNetwork`). The owner may prefer to accept them and let them mean nothing; that would break the plan's "rather than ignoring" rule.
- **The page route returns bytes.** The plan names only `snapshot(document, options)`. Returning `{ bytes, report }` is a proposal; a `Blob` suits a page that downloads it, and a stream suits large output. The Chrome step may need a different handoff (E6: messages up to 31 MiB pass, so chunks of 8 MiB or less) and reuses `walk` and the bundle only. Decided 2026-12-05 (D55): the owner chose 'Smaller chunks per evaluate (Recommended)'; [B10d](../ready/B10d-chunked-transfer-from-the-page.md) changes the hand-off.
- **Bundle committed or built.** Committing a generated file makes review noisy. The alternative (build in `typecheck`) changes `check-code` and conflicts with CI work in flight.
- **esbuild's install script and pnpm: decided 2026-12-05 (D54).** The owner chose 'Keep it (Recommended)': `allowBuilds: { esbuild: false }` stays in `pnpm-workspace.yaml`. If the licenses of esbuild ever fail the allow-list, rolldown is the plan's alternative.
- **Secrets before the forms todo (D56, D58).** The walker drops `input` values and `textarea` text when `formText` is false, but it does not yet know password, hidden, payment and one-time-code fields as plan 5.6 lists them. Until the forms todo, no real page should be saved with this route.
- **Row 11 is not written yet.** Its todos (styles, resources, shadow trees, forms and canvas, frames) depend on the shape that this walker fixes, so they are written after this todo is done.
- **First fixture only.** The text fixture has no styles, so equality of boxes and pixels says little about CSS. CSS is dropped here by decision (D24); the styles todo of row 11 changes that. The `hidden` paragraph is kept with its `hidden` attribute: the hand-written file drops it, and both show no text for it.

## Definition of done

- [x] Claimed: first commit moved this file `ready/` -> `ongoing/`
- [x] Follows the applicable guidelines
- [x] Both `/code-review` rounds run per `AGENTS.md`; findings and fixes in commit messages
- [x] `/write-readable-code` run if code changed; findings fixed or explained, listed in commit messages
- [x] Prose drafted with `/writing` and reviewed with `/writing-review`
- [x] `make check` and `make test` green
- [x] Moved `ongoing/` -> `done/` in the last work commit; plan updated; Implementation Record added

## Implementation Record (2026-12-05)

### What was built

- **Core.** The report gained the optional `getters` (`early`, `isolated`, `late-unflagged`, `late-flagged`) and `flags` (`frame-unavailable`), and `PackOptions` carries both. Two loss codes were added: `shadow-root-dropped` and `getters-replaced`. Both drop content, so a report that holds either is `partial`. A replaced getter means the tree may be wrong, and an open shadow root's content is missing from the file. D27's rule decides, so no exception was needed. `Report.version` stays the constant in `src/version.ts` because the package is private and changesets skip private packages (D23); a test compares it with `package.json`.
- **The walker** (`walk.ts`, `getters.ts`) reads the light tree in one synchronous, iterative pass. It calls only DOM functions that `install` saved, through the saved `Reflect.apply`, and keeps its state in null-prototype objects. It never uses `for...of`, spread, `push`, `Map`, `JSON` or recursion. It skips comments, processing instructions, `template` content and closed shadow roots, drops the `value` of every html `input` and the children of every `textarea`, and resolves `href` on `a` and `area` unless the raw value starts with `#`.
- **Install modes** (`install.ts`, `frame-check.ts`, `install-entry.ts`). `new-document` gives `early`, `isolated-world` gives `isolated`. A `late` install lists suspect functions (not native, or named wrongly), and the walk then reads the page again through a fresh `about:blank` frame's getters and compares that read with the tree it keeps. A difference, a suspect or a replaced frame tool gives `late-flagged` and the loss `getters-replaced`; a frame that cannot be made gives the flag `frame-unavailable`. The frame adds one node, two mutation records and one `load` event.
- **The bundle** (`scripts/bundle.mjs`, `inject.ts`). esbuild builds `INSTALL_SCRIPT` and `INJECTED_SCRIPT`, which are committed in `src/generated/injected.ts` (142 KB); `test/bundle.test.ts` fails on a stale file. The host wraps the scripts in arrows whose parameters are `PACKMEIN_MODE` and `PACKMEIN_HOOK`, so no global holds them. The install script defines one frozen, non-writable, non-configurable property on `window` that carries its own `walk`, made at document start.
- **`snapshot`** and `unsupportedInPage` give the page route; `run` returns base64 chunks of at most 8 MiB raw.
- **Harness.** `in-chrome.ts` registers early scripts, runs them in an isolated world, tracks that world's context and reads the true tree through the DevTools Protocol. About 36 attack pages (`snapshot-pages.ts`) run in `snapshot-hostile.test.ts` in every mode; `snapshot-walk.test.ts` holds 27 edge cases; `snapshot-text.test.ts` runs the first fixture end to end and equals the hand-written file. Browser unit tests add 12 (`bundle`, `unsupported`), core adds 6.
- **Size.** About 1,250 changed lines in `src/` against the planned 550 to 600, and 3,300 lines in all besides the lockfile and the generated file. The todo named a split (core names and `frame-check.ts` first); it was not taken, because the hostile tests need all of it together.

### Deviations from the todo

- **`walk(document, installed, options)` takes `installed`,** and `WalkResult` gains `url`. The todo had `walk(document, options?)`; the saved getters have to come from somewhere the page cannot reach.
- **`install(mode)` has no document parameter.** A late install judges at walk time, so the frame comparison covers the very tree that becomes the records.
- **The hook carries its own `walk`** (D22 made stronger): a page that replaces a built-in after document start cannot change the code that reads it.
- **`install-entry.ts` is the entry of `INSTALL_SCRIPT`,** as the target-files table says; one step said `install.ts`.
- **Host-wrapped scripts** with parameters, not prepended constants.
- **`INSTALL_SCRIPT` refuses `late`.** A hook defined late would use the page's own `Object.freeze` and `defineProperty`.
- **`limits.nodes` over 100,000 is refused** by the walk, as `pack` would refuse it later.
- **`cost.ts` changed,** though the todo said no measure changes: a `data:` keyword in a Content Security Policy was read as a data address and scored the size as 0.9927. A lookahead fixes it, with a regression test.
- **`allowBuilds: { esbuild: false }` in `pnpm-workspace.yaml`.** The todo says to ask the owner first. pnpm 12 fails the install on an unreviewed build script, so the deny was needed to install at all. It stops esbuild's own install script from running; the bundle still builds, because esbuild runs from its prebuilt `@esbuild/*` binary. The licence gate (`make check-code`) passes: esbuild 0.28.2 is MIT.
- **The dist declarations of the browser package now name DOM types** (`walk`, the hook types, `snapshot`); the harness relies on `skipLibCheck`. `layout.md` says so.
- **A page may hold scripts larger than 1 MiB;** the walker records script text and refuses such a node with `INVALID_INPUT`.
- **`template` content is not recorded** and no loss is reported for it.

### Reviews

- **Round one, Opus, 13 findings.** Fixed: `Object.prototype.walk` took over every walk (`Installed` now always owns `walk` and `judge`); the run script found the hook through `globalThis` (now `window`); every `append` read the page's `Object` (now read once); the late frame comparison covered a different read than the one kept (now done on the kept tree, and a throwing page read propagates); options were read through inherited properties and the node limit had no cap; `INSTALL_SCRIPT` accepted `late`; a hidden shadow root passed the comparison; a replaced `createElement` switched the check off without a flag; early modes dropped their suspects. Not fixed, and listed below: chunk size, hook-name discoverability, secrets.
- **Round two, Opus, on the fixed diff, 9 findings.** Fixed: a hostile test that contradicted the frame-tool rule; the frame's own suspects and missing getters were ignored and a failing frame read counted as unavailable (a `load` listener fired by the frame append could swap a frame getter); bad options JSON escaped without a code; README and plan drift (the plan's loss table gained the two rows). Not fixed: see the next list.
- **Readability review,** a fresh subagent given the diff and the skill: 10 findings. Fixed in a separate commit: the `++` inside an index, a misleading `saved` name, an unused parameter, repeated copy loops, an unexplained negation, comments that cited experiment names. Left alone: splitting `readSources`, `readTree` and `prepareEarlyScripts`, which are moves without a behaviour gain.
- **Prose.** This record and the READMEs were drafted with the `writing` skill. The `writing-review` pass is a self-review by the agent that wrote them, not a fresh reader.

### Verification

- `make ci` on the final tree, 2026-12-05: script tests 57 pass; package tests on Node 1,118 pass, 0 fail; on Bun 1,118 ran, 406 skipped (the Chrome tests skip under Bun by design), 0 fail. Typecheck, Biome, knip, jscpd, check-core-references, check-package-direction, check-publishable and check-licenses pass. Two late-injection tests failed in the first full run and were fixed before the PR: one expected no `frame-unavailable` beside a replaced `createElement` (the walk reports both, which is true), and the limit test used a plain-function `appendChild` that the walker rightly flags, so it now wraps it in a Proxy that reads as native.

### Still open, for the owner

- **`late-unflagged` and `complete`.** Decided 2026-12-05 (D41): the status is `partial`. D50 supersedes this for the unflagged case: the status stays `complete`, with the informational loss `getters-unverified`; [B10b](B10b-late-unflagged-reports-partial.md) builds it. As asked: a page that wraps native getters in a Proxy, in its own realm and in each new frame, passes every check and gets `late-unflagged`, which is `complete`. Should that status be `partial`, or the field be a warning only?
- **Chunks do not bound the message.** Decided 2026-12-05 (D55): the owner chose 'Smaller chunks per evaluate (Recommended)'. `run` returns all chunks in one evaluate result, so a file near 30 MiB or more passes the 31 MiB that E6 measured. The fix is to keep the chunks in the page and fetch them one at a time, 8 MiB raw each, and [B10d](../ready/B10d-chunked-transfer-from-the-page.md) builds it.
- **The hook name can be found** through `Object.getOwnPropertyNames(window)`. The random name only stops a page from defining the property first; a page can tell that it is being captured.
- **Secrets the walker does not own.** Decided 2026-12-05 (D56): the owner chose 'B17 for addresses, B15a for the rest (Recommended)'. `href` resolution brings in a base URL's user and password; token query strings, the frame `url`, `meta` csrf tokens, `data-*` attributes and `contenteditable` text are recorded. [B17](../ready/B17-source-address-cleaning.md) takes resolved-link credentials, token parameters and the frame URL; [B15a](../ready/B15a-secret-fields-in-markup.md) takes csrf `meta`, token-like `data-*` attributes and `contenteditable` text.
- **A deleted frame tool** switches the frame check off and gives only `frame-unavailable`; a replaced one gives `late-flagged`. Treating a missing tool as a suspect too is a question for the owner.
- **A bare `INJECTED_SCRIPT`** takes its hook name from a page global; hosts must wrap it. Making it a function of the hook name, and validating the hook it finds, is open. The public `install('new-document')` can also be called late and then reports `early`.
- **`pack` and the verifier run in the page** in the in-page route, so a page that replaced built-ins before the bundle ran can change what they pack and verify. The Chrome route should take the records from the hook and pack them in the host.
- **Scripts over 1 MiB** make the walk throw `INVALID_INPUT`. Decided 2026-12-05 (D53): the owner chose 'Throw INVALID_INPUT (Recommended, as built)'. The text is not cut.
- **The `allowBuilds` deny** is decided 2026-12-05 (D54): the owner chose 'Keep it (Recommended)'. **The `cost.ts` change** above still needs the owner's nod.
- **Untested:** Firefox and WebKit, a Content Security Policy that forbids injected scripts, extension worlds, and frames that the hook does not cover (`srcdoc`, `document.write`, popups).

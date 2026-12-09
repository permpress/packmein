# packmein v1: capture routes feed one packer, and gates prove each step

- **Status:** In progress
- **Date:** 2026-12-03; revised after review, approved by the owner, then amended after experiments E1 to E4, all the same day
- **Baseline:** `main` at `51d5963`, inspected 2026-12-03
- **Asked for by:** the owner: "We'll only build once we have a thorough plan layed out of how we'll achieve this, tech stack defined"
- **Builds on:** [capture engine research](../research/capture-engine/README.md), its [fact-check log](../research/capture-engine/fact-check-capture-engine.md), [Browser Run experiments](../research/capture-engine/browser-run-experiments.md), [MIT decision](../decisions/0002-mit-clean-implementation.md), [source-reading decision](../decisions/0003-read-copyleft-source-for-ideas.md)
- **Todos:** [E1](../todos/done/E1-offline-output.md), [E2](../todos/done/E2-hostile-round-trip.md), [E3](../todos/done/E3-byte-retrieval.md), [E4](../todos/done/E4-large-page-memory.md), [E7](../todos/done/E7-browserless-verification.md), [E8](../todos/done/E8-skeleton-verification.md), [E9](../todos/done/E9-nesting-repair.md), [E10](../todos/done/E10-clean-getters.md), [E11](../todos/done/E11-css-source-in-a-page.md), [E12](../todos/done/E12-canvas-and-video-frames-in-a-page.md), [C8a](../todos/done/C8a-egress-policy-research.md); build: [B1](../todos/done/B1-workspace-and-core.md), [B2](../todos/done/B2-dependency-gates.md), [B3](../todos/done/B3-fixture-server.md), [B4a](../todos/done/B4a-static-scan.md), [B4b](../todos/done/B4b-offline-browser.md), [B4c](../todos/done/B4c-browser-scripts-secrets.md), [B5a](../todos/done/B5a-live-page.md), [B5b](../todos/done/B5b-visible-text.md), [B5c](../todos/done/B5c-text-scores.md), [B5d](../todos/done/B5d-frame-text.md), [B5e](../todos/done/B5e-resources.md), [B5f](../todos/done/B5f-layout-boxes.md), [B5g](../todos/done/B5g-pixels.md), [B6](../todos/done/B6-firefox-and-webkit.md), [B7](../todos/done/B7-state-and-cost-measures.md)

## 1. The goal is one faithful offline file from any route

packmein saves a web page, as rendered, into one HTML file that reads with no network. It runs inside a web page, in Node and Bun, and on Cloudflare Workers. We know it works when the gates in section 8 pass.

### The engine serves a reading product that needs its own plan

The owner's wider idea, recorded here so the engine does not block it:

- Save articles to read offline, such as on a plane: recent saves (the last week) and starred "read later" items.
- An inbox that receives email newsletters, so they stay out of personal email.
- A newsletter aggregator where other people find, read and save newsletters.
- Several users from the start of the design.

Starring, inboxes and discovery belong to the app. The engine must therefore pack HTML it is handed (an email has no address), record the save time, and list each resource by hash so an app can store it once.

**Unresolved:** public newsletter discovery conflicts with private-by-default captures. Newsletter email often carries personal tracking and unsubscribe links. Recommendation: private inboxes first, then a public directory that links to publishers' own pages. Shared copies wait for the deferred legal questions.

## 2. The engine holds only error types

As of 2026-12-03 the repository holds docs, tooling and two packages: `core`, with the error types from todo B1, and the private test harness from todos B3, B4a and B4b. Nothing saves a page yet. Experiments E1 to E6 ran throwaway code, and section 9.1 records them. Reviewers ran a few throwaway checks in Chrome 158, Node 24 and Bun 1.4; section 7 uses their results.

## 3. Existing tools show the hard parts

As of December 2026, in our view:

| Source | Lesson used here |
|---|---|
| [SingleFile](https://github.com/gildas-lormeau/SingleFile) (AGPL, GNU Affero General Public License) | The mature saver; lazy content, fonts, frames and huge pages are the hard cases |
| [`@percy/dom`](https://github.com/percy/cli/tree/master/packages/dom) (MIT) | Serializing styles, shadow trees, canvas and form state |
| [Monolith](https://github.com/Y2Z/monolith) (public-domain style licenses) | Inlining rules and scrolling limits |
| [freeze-dry](https://github.com/WebMemex/freeze-dry) (Unlicense) | Copy the page first, then process only the copy |
| [Heritrix](https://github.com/internetarchive/heritrix3), the Internet Archive's crawler | Budgets, provenance and a status for every file |
| [Webrecorder](https://github.com/webrecorder/browsertrix-crawler) (AGPL) | Staged waiting and comparing saved pages with live ones (ideas only) |

## 4. The owner has settled these

| ID | Decision | Owner's words or source (2026-12-03) |
|---|---|---|
| D1 | MIT license and our own implementation | "it'll be MIT licensed, so we won't use single-file-core" |
| D2 | Copyleft source may be read for ideas, never copied | "we can also borrow ideas from their code (but not copy)" |
| D3 | Targets: web page, Node, Bun, Workers; options such as JavaScript and cookies on or off | Owner's requests |
| D4 | No engine code before this plan is approved, with the tech stack defined | "We'll only build once we have a thorough plan" |
| D5 | Step order: in-page core, Chrome and command line, Workers, capture without a browser, extension, reader app | Owner replied "yes" to the proposed order |
| D6 | Raw research notes stay out of the repository | "we'll leave them out" |
| D7 | Legal questions are deferred | "we'll defer legal questions for now" |
| D8 | The owner has the paid Workers plan | "yeah, we have workers paid" |
| D9 | Cloudflare experiments E5 and E6 may run within the limit in section 9.1 | "yes, run them" |
| D10 | Packages are published under `@packmein` and split by role; see the [package decision](../decisions/0004-split-packages-under-packmein-scope.md) | "the packages will be @packmein namespaced, so we'll split them up appropriately" |
| D11 | This plan is approved, including sections 5 to 8, the license list and deferring web archive formats | "the plan is approved" |
| D12 | Throwaway code for E1 to E4; typed text only on request; fonts embedded in personal copies; newsletters private first | "We may proceed with all 4" |
| D13 | One pnpm workspace | "we'll use a pnpm workspace" |
| D14 | The reader app has its own repository | Asked whether a particular app, in its own repository, is this plan's reader app, with "yes" recommended, the owner replied "Yes, [the app] is the reader app" |
| D15 | A browser verifies saved files. Without a browser, a narrow output form with its own checker, shipped only after experiment E7 passes | "recommendations are good" |
| D16 | The stricter page-writing rules from E1 and E2 apply | "recommendations are good" |
| D17 | "Cookies off" means no cookie is sent or stored, in a browser packmein starts; elsewhere it is unsupported | "recommendations are good" |
| D18 | Binary data travels in bounded chunks outside records; Workers size limits stay provisional | "recommendations are good" |
| D19 | CI performs releases. Our reading, which the owner may correct: no per-release approval, so staged publishing is dropped | "the pipeline will perform releases" |
| D20 | Verify a skeleton with tokens (design A) with E8's hardening | On 2026-12-05 the owner chose design A for E8: "go with A for E8" |
| D21 | Repair three nesting classes; refuse the rest | On 2026-12-04 the owner answered "yes" to "Do you accept repairing those three classes and refusing the rest?" |
| D22 | Save the DOM getters at an early hook behind a frozen object; a pristine frame is no source of truth (extended by D38) | On 2026-12-05 the owner chose 'Early hook + frozen object' for E10 (clean getters) |
| D23 | No changeset for B8's `@packmein/core` types until the engine pieces (B9 onward) give them a use | On 2026-12-05 the owner chose 'Not yet' for a changeset on B8's new types |
| D24 | Drop CSS with a reported loss until the styles todos | On 2026-12-05 the owner chose 'Drop CSS with a loss for now' |
| D25 | One set of limits on every route as the default; the Chrome step overrides it per route | On 2026-12-05 the owner chose 'One set now, per route later' for limits |
| D26 | `limits.totalBytes` bounds the embedded output bytes only: the raw bytes of everything the file embeds, a resource used twice counted twice. It does not bound spool bytes, and a resource nothing uses does not count. `limits.resourceBytes` still bounds each resource | On 2026-12-05 the owner chose 'Embedded output bytes only' for `limits.totalBytes` |
| D27 | A file is `partial` only when a loss drops content. Losses that follow from the options or from policy are listed in `losses` and keep the file `complete` | On 2026-12-05 the owner chose 'Only losses that drop content' for when a file is `partial` |
| D28 | The browser verifier's scan stays strict: fragments only on `usemap` and `href`, any `style` attribute a violation, elements outside HTML and `noscript` banned. It loosens only with evidence, when the styles todo needs `style` attributes | On 2026-12-05 the owner chose 'Yes, keep it strict' for B9d's scan |
| D29 | The default limits are 25 MiB per resource (`resourceBytes`) and 200 MiB in all (`totalBytes`), provisional until the Chrome step measures real pages; per-route overrides come later (D25) | On 2026-12-05 the owner chose '25 MiB per resource, 200 MiB total' for the defaults |
| D30 | B9g keeps three rules as built: `name` and `for` stay copied onto both halves of a repair split; the `rt` and `option` rules read the parent only; a table part inside the same part (such as `tr` in `tr`) stays refused until real pages show how often it occurs | On 2026-12-06 the owner chose 'Keep copying', 'Keep the rule as built' and 'Keep refused for now' for those three B9g questions |
| D31 | The packer and the offline scan agree on the frame depth limit, so that our own scan never flags a file the packer released | On 2026-12-06 the owner chose 'Yes, align them' for B9e's depth question |
| D32 | `element-dropped` and `attribute-dropped` are split: a drop that policy requires reports `element-dropped-by-policy` or `attribute-dropped-by-policy` and keeps the file `complete`; a drop of page content keeps the old code and makes the file `partial` | On 2026-12-05 the owner chose 'Split them' for the two policy-and-content codes |
| D33 | `state-dropped` counts as content until the serializer writes element state; it then flips to informational | On 2026-12-05 the owner chose 'Count it as content until state is written' for `state-dropped` |
| D34 | The spool bound stays as built: there is no `limits.spoolBytes`, and a host that spools in memory bounds it | On 2026-12-05 the owner chose 'Acceptable, host bounds it' for the spool bound |
| D35 | A Chrome that packmein starts reaches the network only through design P, the resolving SOCKS5 proxy of C8a: it resolves each name once, refuses an answer that is private and connects to the address it checked. A refusal is named from the proxy's log. The driver refuses a start address that is not http or https | On 2026-12-05 the owner answered 'Yes, design P (Recommended)' to the question whether design P, the resolving SOCKS5 proxy (the C8a result), is the egress mechanism for a Chrome that packmein starts |
| D36 | A supplied Chrome (C2b) may be captured only through a per-context proxy that it can reach, with a WebRTC fix that the caller controls. Otherwise `allowPrivateNetwork: false` is `UNSUPPORTED_OPTION` there | On 2026-12-05 the owner accepted the C8a recommendation for a supplied Chrome (the question: may it be captured without a proxy it can reach) |
| D37 | B11d reads each stylesheet as CSSOM text, with each `url()` resolved against the sheet's address (E11 result 'RB'). The synchronous copy refetches no served text | On 2026-12-05 the owner accepted the E11 recommendation for how the walker reads stylesheets |
| D38 | Canvas (B16): the walker reads a canvas synchronously with the saved `toDataURL`. The early hook also wraps `getContext` and `attachShadow`, which extends D22's saved getters (E12) | On 2026-12-05 the owner accepted the E12 recommendation for reading canvases |
| D39 | `@packmein/cdp` keeps re-exporting the core names that `node` and `cli` need, as C1a built it ([PR #61](https://github.com/permpress/packmein/pull/61)). The package table gains no core line for `node` | On 2026-12-05 the owner accepted the re-exports as built, which answers C1a's open question |
| D40 | A WebGL canvas that cannot be read (no preserved buffer, read after the draw's task) is a content-dropping loss, so the file is `partial`. B16 adds the loss code, and `LOSS_DROPS_CONTENT` lists it as `true` | On 2026-12-05 the owner answered E12's question whether a canvas that may be blank makes the file `partial`: yes |
| D41 | A walk with a late hook and no flag (`getters: 'late-unflagged'`) may not report `complete`: it reports `partial`, with a loss code. This changes B10's built behaviour; B10b carries the change. Superseded by D50 for the unflagged case | On 2026-12-05 the owner answered B10's open question whether `late-unflagged` may be `complete`: no. D50 reverses that for a walk that nothing flagged |
| D42 | B11a writes the delimiter `<` as `\3c`, so a range query such as `@media (width < 600px)` becomes invalid. We accept this as a fidelity loss for now | On 2026-12-05 the owner accepted this fidelity loss of B11a for now |
| D43 | B11a keeps `url(#id)`, a reference that is only a fragment, as written, because it loads nothing. B11f makes the change in core's CSS rewriter; B11a merges first without it | On 2026-12-05 the owner chose to keep fragment-only `url()` references as written |
| D44 | A sheet of about 300 KB that is dense with unresolved references and passes `RECORD_LIMITS.textLength` after B11a's rewrite is refused. We accept this for now | On 2026-12-05 the owner accepted B11a's refusal of such a sheet for now |
| D45 | The serializer drops a `fill`, `stroke`, `filter` or similar presentation attribute whose value holds `url(` when it sits on an HTML element, and reports a loss (the B9f finding, seed 11). B9h builds it | On 2026-12-05 the owner chose to drop these attributes with a loss, which answers B9f's owner question 1. On 2026-12-06 the owner agreed to widen the rule when the fuzz found values other than `url(` that the scan flags (B9h, seed 47). D85 (2026-12-06) accepts the widened rule as final |
| D46 | B12e builds a video's current frame as its poster, for same-origin and CORS video once a frame has loaded | On 2026-12-05 the owner accepted the E12 video recommendation: build the frame as a poster |
| D47 | Metadata addresses (`169.254.169.254` and its like) are refused even when `allowPrivateNetwork` is on, as a rule of their own | On 2026-12-05 the owner accepted the proposal in C8b and C8d |
| D48 | The port policy is Chrome's own list of restricted ports, with no allowlist of ours | On 2026-12-05 the owner accepted the proposal in C8b and C8d |
| D49 | The message limit of `@packmein/cdp` is counted in bytes and enforced by the transport (C2a, C2b). The client keeps its check in characters as a backstop | On 2026-12-05 the owner chose to count the limit in bytes and enforce it in the transport |
| D50 | A late walk whose frame check finds nothing stays `complete`, and the walker adds the informational loss `getters-unverified` (`LOSS_DROPS_CONTENT` lists it as `false`). A late walk that flags a replaced getter is `partial` with the existing `getters-replaced`. This supersedes the 'may not be complete' part of D41; B10b carries the change | On 2026-12-05 the owner read the consequence of D41, that a page-route `snapshot()` is always a late walk and so every page-route capture would be `partial`, and chose 'Partial only when something suggests a replaced getter' |
| D51 | H1's proxy for the live reference browser follows D48: Chrome's own list of restricted ports, with no allow-list of ours. H1 drops its 80, 443, 8080 and 8443 list | On 2026-12-05 the owner answered 'Yes, same rule everywhere' to the question whether H1 follows D48 |
| D52 | With `allowPrivateNetwork` on, the egress proxy still runs and is an open relay into the private network for any local process while a capture runs. It listens on loopback only, and the docs say so | On 2026-12-05 the owner chose 'Accept, document it' after reading that consequence of D47 (C8d) |
| D53 | A script (or any text node) over 1 MiB makes the walk throw `INVALID_INPUT`, as B10 built it. The text is not cut | On 2026-12-05 the owner chose 'Throw INVALID_INPUT (Recommended, as built)' |
| D54 | `pnpm-workspace.yaml` keeps `allowBuilds: { esbuild: false }`, which B10 added so that pnpm 12 installs | On 2026-12-05 the owner chose 'Keep it (Recommended)' |
| D55 | The page hands its output out in fixed chunks of 8 MiB raw, one chunk per evaluate, under E6's 31 MiB, and the caller joins them. [B10d](../todos/ready/B10d-chunked-transfer-from-the-page.md) changes `run` to hold the file in the page and return one chunk by index | On 2026-12-05 the owner chose 'Smaller chunks per evaluate (Recommended)' |
| D56 | Secrets that the walker does not own go to two todos. B17 takes resolved-link credentials, token parameters and the frame URL. B15a takes `meta` csrf tokens, token-like `data-*` attributes and `contenteditable` text. Both todos widen their scope, steps and tests | On 2026-12-05 the owner chose 'B17 for addresses, B15a for the rest (Recommended)' |
| D57 | B17's parameter list leaves out `code`, `key` and `state`. A caller may add names with an option (`PackOptions.tokenParameters`, our proposed name) | On 2026-12-05 the owner chose 'Leave them out (Recommended)' |
| D58 | B15a's lists stand as proposed. A hidden input is removed whole. Password, payment and one-time-code fields lose the value only. Each removal reports `state-dropped` | On 2026-12-05 the owner chose 'Approve as proposed (Recommended)' |
| D59 | A closed shadow root that is written open reports no loss. B13 adds an optional report field (proposed name `shadowRoots`, like `getters`) that says whether closed roots were tracked | On 2026-12-05 the owner chose 'A report field, no loss (Recommended)' |
| D60 | The packer, not the route, owns `sha256` and the media type of every resource (B12a) | On 2026-12-05 the owner chose 'Yes, the packer owns both (Recommended)' |
| D61 | `media: 'embed'` keeps the default limit of 25 MiB per resource (B12e), so most video fails with `oversized` unless the caller raises `resourceBytes` | On 2026-12-05 the owner chose 'Keep 25 MiB (Recommended)' |
| D62 | B12e always drops `autoplay` and `preload`, so a saved file never starts to play by itself | On 2026-12-05 the owner chose 'Always drop them (Recommended)' |
| D63 | `style-dropped` stays informational (B11b), so a page that loses a whole stylesheet stays `complete` | On 2026-12-05 the owner chose 'Informational (Recommended)' |
| D64 | Two new loss codes are accepted: `address-cleaned` (informational, B17) and `state-dropped` for removed secret fields (B15a), which counts as content under D33 until the forms todos land | On 2026-12-05 the owner chose 'Accept both (Recommended)' |
| D65 | SVG and MathML follow a staged path. First `image/svg+xml` in `img` and in CSS images, after a sanitising pass in core ([B18a](../todos/ready/B18a-sanitise-svg-images.md)). Then allowlisted inline SVG. MathML comes last. [B18](../todos/ready/B18-svg-and-mathml.md) is decided and lists the later stages as later todos | On 2026-12-05 the owner chose 'Staged path (Recommended)' |
| D66 | A page capture with a cross-origin image that lacks CORS returns `partial` with `resource-unreadable` (B12b). The page route does not refuse the page | On 2026-12-05 the owner chose 'Return partial (Recommended)' |
| D67 | The harness's `fixture.json` gains an optional `options` object (B12b adds it; B12d uses it for `fonts`) | On 2026-12-05 the owner chose 'Accept (Recommended)' |
| D68 | `formText: true` is unsupported on the page route (B15c). `unsupportedInPage` keeps refusing it; the Chrome route passes the option to the walker | On 2026-12-05 the owner chose 'Unsupported on the page route (Recommended)' |
| D69 | C2a's Chrome floor is the CI Chrome (158 today) and newer. The README promises that and makes no claim about 136 | On 2026-12-05 the owner chose 'The CI Chrome and newer (Recommended)' |
| D70 | C2a offers `noSandbox` as an explicit option that a caller sets on purpose. It is documented and never a default | On 2026-12-05 the owner chose 'Explicit option, documented (Recommended)' |
| D71 | The command line accepts `--help`, `--version` and the viewport scale suffix (`WxH@S`). Plan 5.5 lists them (C11a) | On 2026-12-05 the owner chose 'Allow them (Recommended)' |
| D72 | A capture that cannot keep the cookies option is a plain failure with the reason, and the command exits 1 (C7a). It gets no new error code in this decision | On 2026-12-05 the owner chose 'Plain failure with the reason, exit 1 (Recommended)' |
| D73 | A navigation that ends with an HTTP status of 400 or more throws `NAVIGATION`, with the status in the message (C3) | On 2026-12-05 the owner chose 'Throw for 400 and above (Recommended)' |
| D74 | C6b flags bytes that may differ from the displayed ones through `via` only. No new report field and no loss | On 2026-12-05 the owner chose '`via` only (Recommended)' |
| D75 | `profile` is always a dedicated profile. No option or test points packmein at a person's own profile (C7b) | On 2026-12-05 the owner chose 'No, dedicated profiles only (Recommended)' |
| D76 | The Node 26 run is a separate CI job (C12) | On 2026-12-05 the owner chose 'Separate job (Recommended)' |
| D77 | C9a's default spool bound (`maxBytes`) is 4 GiB | On 2026-12-05 the owner chose '4 GiB (Recommended)' |
| D78 | C10 adds no whole-bytes check of the final output. Design A only, as D20 decided | On 2026-12-05 the owner chose 'No, design A only (Recommended)' |
| D79 | B12d closes an open stylesheet before it appends hoisted fonts. B11a's done record and B12d say so | On 2026-12-05 the owner chose 'Close in B12d (Recommended)' |
| D80 | B11b checks that a handle's context fits where the rewriter put it, and gains the steps and tests | On 2026-12-05 the owner chose 'Yes, B11b checks it (Recommended)' |
| D81 | Lazy content that a scroll stop leaves unloaded is a known limit for now (C4), with no loss. The owner decides again after the real-page run | On 2026-12-05 the owner chose 'Known limit now, decide after the real-page run (Recommended)' |
| D82 | C6a's eager-read budget is 1 GiB of spool, and the real pages of C14 measure it | On 2026-12-05 the owner chose '1 GiB, measure on real pages (Recommended)' |
| D83 | The route's user-agent token stays `packmein/<version>`. The steps of C3, C14 and H1 that waited on it are satisfied. The owner's typed yes for the live run (C14) was not given and is still needed | On 2026-12-05 the owner chose 'Keep `packmein/<version>` (Recommended)' |
| D84 | H1's robots matching uses the token `packmein`, the route's token (D83), with no `packmein-harness` token and no caller suffix. The question was: 'H1's robots matching wants its own packmein-harness token, but D83 keeps packmein/<version> and C3 allows no caller suffix. Which?' | On 2026-12-06 the owner chose 'Match robots on `packmein` (Recommended)' |
| D85 | The widened rule of B9h (drop loading functions and unsafe characters in presentation attributes on HTML elements, PR #68) is final. D45's reading of `url(` is widened by D85. The question was: 'is the widened rule (drop loading functions and unsafe characters in presentation attributes on HTML elements) the final form?' | On 2026-12-06 the owner chose 'Keep the widened rule (Recommended)' |
| D86 | A resource handle used as a presentation value (`fill: {resource}`) is a policy drop too: it reports `attribute-dropped-by-policy`, not `reference-dropped`. B9i builds it. The question was: 'should the handle case be a policy drop too?' | On 2026-12-06 the owner chose 'Yes, same policy drop (Recommended)' |
| D87 | The product keeps Chrome's `IsolateSandboxedIframes` feature on, and a capture relies on sessions for sandboxed frames (C1b). The question was: 'keep Chrome's IsolateSandboxedIframes feature on in the product and rely on sessions?' | On 2026-12-06 the owner chose 'Keep it on (Recommended)' |
| D88 | A popup or a shared worker is covered by the proxy of D35, which refuses private addresses whatever opens the connection. The target tree does not attach them, and a test fails if Chrome starts attaching them (C8d). The question was about popups and shared workers, which Chrome 158 does not attach through the page | On 2026-12-06 the owner chose 'Proxy covers it, tree ignores them (Recommended)' |
| D89 | `Target` in `@packmein/cdp` carries `waitingForDebugger`, so C5b can report a target that was set up late (C5b) | On 2026-12-06 the owner chose 'Yes, add it (Recommended)' |
| D90 | A research todo, E13, finds why `Page.crash` on a frame's session did not mark a crash on the Linux CI runner (the C1b finding) | On 2026-12-06 the owner chose 'Yes, a research todo (Recommended)' |
| D91 | `close()` in `@packmein/node` waits 2 s for a graceful Chrome exit before it kills the process group (C2a) | On 2026-12-06 the owner chose 'Keep 2 s (Recommended)' |
| D92 | One small follow-up todo, C2c, covers three C2a leftovers: write backpressure and a cap on the pieces of one message in `pipeConnection`, the next Chrome candidate when the first fails `--version`, and a deliberate `close()` that the client does not read as a crash | On 2026-12-06 the owner chose 'Yes, one small todo (Recommended)' |
| D93 | The harness's launcher calls the launcher of `@packmein/node`, so there is one way to start Chrome. The harness keeps its sinkhole and proxy flags through options (C8d) | On 2026-12-06 the owner chose 'Yes, in C8d (Recommended)' |
| D94 | Both loss names stand: `getters-unverified` (B10b, merged) and `control-character-replaced` (B9j, informational, replaces a control character with U+FFFD) | On 2026-12-06 the owner chose 'Accept both (Recommended)' |
| D95 | The 11 presentation names on an `iframe` element itself report `attribute-dropped-by-policy`, as on other HTML elements. B9k builds it. The question was: 'on an iframe element itself, the 11 presentation names are not in IFRAME_ATTRIBUTES; a handle or url( text value there reports attribute-dropped (content, partial); should a follow-up send the iframe case to the policy code too?' | On 2026-12-06 the owner chose 'Yes, a small todo (Recommended)' |
| D96 | A test through `pack` checks that a file whose only loss is a presentation-attribute policy drop is `complete`, for an HTML element and for an `iframe` (B9k). The question was: 'should a test check complete through pack for a policy-only loss list?' | On 2026-12-06 the owner chose 'Yes, add one (Recommended)' |
| D97 | B9j replaces a control character with U+FFFD in text as well as in attribute values; text does not get a space. The question was: 'a control character is replaced with U+FFFD; a form feed in a pre was whitespace; should text use a space instead?' | On 2026-12-06 the owner chose 'Keep U+FFFD (Recommended)' |
| D98 | A link whose `href` starts with a control character is dropped as `reference-dropped`, so the file is `partial`; B9j does not strip leading control characters before the scheme check. The question was: 'a link whose href starts with a control character is dropped as reference-dropped (partial); accept, or strip leading controls before the scheme check?' | On 2026-12-06 the owner chose 'Drop it, `partial` (Recommended)' |
| D99 | `connectEndpoint` accepts only a `/devtools/browser/<id>` path and refuses any other with `INVALID_INPUT`, which does not echo the path. C2d builds it. The question was: 'should a loopback endpoint be required to use a /devtools/browser/ path? Any path is accepted now, so a page address connects but then cannot create contexts.' | On 2026-12-06 the owner chose 'Require the browser path (Recommended)' |
| D100 | C2b keeps the runtime's built-in `WebSocket`. A server that completes the handshake and never answers the close leaves the socket open, `close()` waits 2 s, and the node README says so. Revisit if a real run hits it | On 2026-12-06 the owner chose 'Not now, document it (Recommended)' |
| D101 | C12 measures Bun's WebSocket message ceiling above 40 MiB and records it, so the default of the byte limit is not a guess | On 2026-12-06 the owner chose 'Measure it in C12 (Recommended)' |
| D102 | A small research todo, E14, tests whether the harness sinkhole can read a connection still in its handshake as refused. The question was: 'B10c: a reviewer suspects a separate load failure: the sinkhole counts a connection on arrival, so one still mid-handshake may read as refused, giving "a connection that named no destination". It is untested. Write a todo for it?' | On 2026-12-06 the owner chose 'Yes, a small research todo (Recommended)' |
| D103 | B10c keeps the default 60 s per-test session limit. The question was: 'the default 60 s per-test session limit stays, or is raised above the 100 s step limit so every session shows the named-step message?' | On 2026-12-06 the owner chose 'Keep 60 s (Recommended)' |
| D104 | The remaining `evaluateInChrome` calls get a step limit in a follow-up, B10e. The question was: 'Should the remaining evaluateInChrome calls get a step limit in a follow-up?' | On 2026-12-06 the owner chose 'yes' |
| D105 | A step timeout kills the browser. B10e closes the session a timed-out step ran on. The question was: 'Should a step timeout kill the browser, instead of leaving it up until the session's limit?' | On 2026-12-06 the owner chose 'yes' |
| D106 | B12f lists a resource that the serializer refuses for its type, and a resource of 0 bytes, in `Report.resources` with its outcome and the computed `bytes` and `sha256`. Before it, they never appeared (B12a). The question was: 'refused resources (wrong type) and 0-byte ones never appear in Report.resources. List them, with outcome and computed bytes/sha256?' | On 2026-12-06 the owner chose 'Yes, list them (Recommended)' |
| D107 | The header `bytes` and `sha256` of a blocked, failed or oversized resource stay dropped, as B12a built it, because the packer never saw bytes to check them against. The question was: 'header bytes and sha256 of blocked, failed and oversized resources: drop or pass through?' | On 2026-12-06 the owner chose 'Drop them (Recommended)' |
| D108 | B12g reads the compatible brands of an `ftyp` box with a head longer than 16 bytes, so AVIF with a `mif1` major brand and HEIC are told apart from `video/mp4`. The question was: 'AVIF with a mif1 major brand and HEIC read as video/mp4 and are refused on img. Scan compatible brands (needs a head longer than 16 bytes)?' | On 2026-12-06 the owner chose 'Yes, small follow-up todo (Recommended)' |
| D109 | A header `sha256` must be 64 lowercase hexadecimal characters. Any other text is `INVALID_INPUT`, not a silent `resource-unreadable`. B12f builds it. The question was: 'should a header sha256 have to be 64 lowercase hex characters, with a loud INVALID_INPUT, instead of a silent resource-unreadable?' | On 2026-12-06 the owner chose 'Yes, loud INVALID_INPUT (Recommended)' |
| D110 | The pure-JavaScript SHA-256 stays. Whether `crypto.subtle` is faster where it exists is measured with the Workers step, and no todo is written now. The question was: 'Follow-up to use crypto.subtle where it exists and measure on Workers?' | On 2026-12-06 the owner chose 'Later, with the Workers step (Recommended)' |
| D111 | C3a reports a scripts-off single-page app that shows an empty shell, as an informational note. The question was: 'should the report say a scripts-off single-page app shows an empty shell?' | On 2026-12-06 the owner chose 'Yes, add a note (Recommended)' |
| D112 | C3 gives a popup, a shared worker and a service worker no user-agent token (D88), and that stays acceptable for plan 5.6's rule that the route identifies itself. The question was: 'popups, shared workers and service workers get no user-agent token (D88). Acceptable for plan 5.6's identifies itself?' | On 2026-12-06 the owner chose 'Acceptable (Recommended)' |
| D113 | A prerendered page that becomes the shown document gets the viewport in C5b's work on frames and targets, not in a separate todo. The question was: 'prerendered page that becomes the shown document gets no viewport: follow-up in C5b's area?' | On 2026-12-06 the owner chose 'Fold into C5b (Recommended)' |
| D114 | C3's `finalUrl` is returned as Chrome reports it. B17 strips credentials and token parameters where the report is built. The question was: 'strip in navigate or leave to B17?' | On 2026-12-06 the owner chose 'Leave it to B17 (Recommended)' |
| D115 | The wait defaults of C3 (30 s, 3 s, 500 ms, 25%, 60 s) and the C1c limits (`stuckMs` of 10 s, 50,000 records) stay proposals until C13 measures real pages. The questions were: 'wait defaults wait for C13's measurement?' and the one about 10 s and 50,000 records | On 2026-12-06 the owner chose 'Yes, keep as proposals (Recommended)' and 'Proposals until C13 (Recommended)' |
| D116 | The `open-live` test timeout that C3's run showed once is not chased unless it shows again, and no todo is written. The question was about that timeout | On 2026-12-06 the owner chose 'Only if it shows again (Recommended)' |
| D117 | B10f is approved, and an agent builds it: `settled()` waits a bound for silent open connections before each check and before the kill, and `notPassedOn()` stays synchronous. The question was: 'approve the sinkhole fix (bounded wait for silent open connections before each check and before the kill; notPassedOn() stays synchronous)?' | On 2026-12-06 the owner chose 'Approve (Recommended)' |
| D118 | The bound of B10f's wait is 5 s. The question was: 'the bound of the wait for a silent connection: 5 s?' | On 2026-12-06 the owner chose '5 s (Recommended)' |
| D119 | A connection that Chrome closes silent stays listed as `a connection that named no destination`. The question was: 'a connection Chrome closes silent stays listed?' | On 2026-12-06 the owner chose 'Yes, stays listed (Recommended)' |
| D120 | Callers of B10f's wait that discard the list (state, pixels, boxes, reference, resources) skip the wait. The question was: 'callers that discard the list skip the wait?' | On 2026-12-06 the owner chose 'Yes, skip it (Recommended)' |
| D121 | No GitHub workflow on a spike branch runs E14's delay test on the CI image for now. The question was: 'one GitHub workflow on a spike branch to try the CI image?' | On 2026-12-06 the owner chose 'No, not now (Recommended)' |
| D122 | C6a keeps the charset of a stylesheet from its header only; a charset named by a `meta` element or an `@charset` rule is not read until C13. The question was: 'keep charset from meta/@charset too?' | On 2026-12-06 the owner chose 'Acceptable until C13 (Recommended)' |
| D123 | C6a's four parallel reads and the 1 GiB eager budget (D82) stay until C14 measures real pages. The question was: 'four parallel reads and the 1 GiB eager budget (D82)?' | On 2026-12-06 the owner chose 'Keep four (Recommended)' |
| D124 | A request that the egress proxy refuses counts as `blocked`. C8d maps the proxy's refusal signal to it. The question was: 'does a request the proxy refuses count as blocked?' | On 2026-12-06 the owner chose 'Yes, map to blocked (Recommended)' |
| D125 | A cache answer with no data events stays the miss `size-unknown` in C6a, and C6b rescues it. The question was: 'cache answers with no data events stay miss size-unknown, C6b rescues?' | On 2026-12-06 the owner chose 'Keep, C6b rescues (Recommended)' |
| D126 | When one address was requested twice, any request that gave bytes serves the resource. The question was: 'duplicate address: any request that gave bytes serves?' | On 2026-12-06 the owner chose 'Yes (Recommended)' |
| D127 | The reasons of C6a's misses stay internal and reach the report through the losses that C9b writes. The question was: 'miss reasons stay internal, carried by C9b's losses?' | On 2026-12-06 the owner chose 'Internal, carried by losses (Recommended)' |
| D128 | The 24 MiB image's memory figure of C6a (an upper bound of 233 to 728 MiB for the test process) is measured by C10 and C13, not by a todo of its own. The question was: 'the 24 MiB image memory figure?' | On 2026-12-06 the owner chose 'C10/C13 measure it (Recommended)' |
| D129 | `hook-missing` stays an internal `CdpErrorKind` of C5a, with no public error code. The question was: 'hook-missing: its own CdpErrorKind?' | On 2026-12-06 the owner chose 'Keep as internal kind (Recommended)' |
| D130 | The pack and the verifier share the capture's deadline in C9b. The question was: 'pack and verifier share the capture deadline in C9b?' | On 2026-12-06 the owner chose 'Yes, share it in C9b (Recommended)' |
| D131 | C5a's limits of 128 Mi characters for a read and 32 MiB for a message stay until C10 and C13 measure them. The question was: '128 Mi-char read and 32 MiB message limits?' | On 2026-12-06 the owner chose 'Keep until C10/C13 (Recommended)' |
| D132 | A `pushState` that completes the same document is tolerated: C5a's one-document check does not see it. The question was: 'pushState tolerated?' | On 2026-12-06 the owner chose 'Yes, tolerated (Recommended)' |
| D133 | A 10 s registration timeout that leaves an early script on the caller's tab is folded into the reviews of C9b and C2c. The question was: '10 s registration timeout leaving an early script?' | On 2026-12-06 the owner chose 'Fold into C9b/C2c review (Recommended)' |
| D134 | An abort test inside the verifier is added to C9b's tests. C5a's abort test aborts before the keep command. The question was: 'abort test inside the verifier?' | On 2026-12-06 the owner chose 'Add to C9b's tests (Recommended)' |
| D135 | The core spool tests that Bun's 5 s per-test default fails under load get a 30 s timeout in a small todo, B8b. The question was: 'Bun 5 s per-test default fails core spool tests under load?' | On 2026-12-06 the owner chose 'Yes, small todo (Recommended)' |
| D136 | B12f adds the public `ResourceOutcome` value `refused` for a resource that the serializer refuses for its type. The question was: 'add `refused` to `ResourceOutcome`?' | On 2026-12-07 the owner chose 'Approve `refused` (Recommended)' |
| D137 | C3a reports a scripts-off empty shell as the informational loss `scripts-off-empty-shell`: scripts off, a script present, no body text and 5 or fewer elements. The counts stay proposals until C13 checks them. The question was: 'C3a: informational loss `scripts-off-empty-shell` with these counts?' | On 2026-12-07 the owner chose 'Approve, counts stay proposals (Recommended)' |
| D138 | C9b takes the cookie check and the cookie loss from `launched.cookies`, and its end-to-end test makes `cookies-stored` fail a capture. C7a's record asks for it. The question was: 'C9b takes the cookie check and loss from `launched.cookies`, with an end-to-end `cookies-stored` test?' | On 2026-12-07 the owner chose 'Yes (Recommended)' |
| D139 | B10g marks a connection whose request cannot be parsed as `an unreadable request` at once, so a check does not wait 5 s for it. The question was: 'mark an unparseable connection as an unreadable request at once?' | On 2026-12-07 the owner chose 'Yes (Recommended)' |
| D140 | B10g makes `refusedConnections` race its wait against a lost page, so a crash is not reported as a refusal first. The question was: '`refusedConnections` races its wait against a lost page?' | On 2026-12-07 the owner chose 'Yes (Recommended)' |
| D141 | B10g throws a `RangeError` for a `settleMs` above 2^31-1. The question was: 'RangeError for settleMs above 2^31-1?' | On 2026-12-07 the owner chose 'Yes (Recommended)' |
| D142 | B10f gets no extra Chrome test for the callers that skip the wait, no timer-cleared test and no 15 to 20 forced-stall runs. The question was: 'extra tests for B10f: a Chrome test for skipping callers, a timer-cleared test, 15 to 20 forced-stall runs?' | On 2026-12-07 the owner chose 'None of them (Recommended)' |
| D143 | The 25 MiB tests in `pack-limits.test.ts` get a 30 s timeout only if GitHub's Bun run fails on them. The question was: '25 MiB tests in pack-limits.test.ts also 30 s?' | On 2026-12-07 the owner chose 'Only if GitHub's Bun run fails on them (Recommended)' |
| D144 | `connectEndpoint` does not return the cookie policy until C7b needs it. The question was: 'connectEndpoint returns the cookie policy?' | On 2026-12-07 the owner chose 'Leave until C7b (Recommended)' |
| D145 | C7a does not check the on-disk cookie store after close, because Chrome writes it late and the harness removes the profile. `Storage.getCookies` is the evidence. The question was: 'an on-disk cookie-store check after close?' | On 2026-12-07 the owner chose 'Accept (Recommended)' |
| D146 | `node-cookies.test.ts` keeps its 11 Chrome launches, and the long rows of `layout.md` stay unsplit. The question was: 'node-cookies.test.ts launches 11 Chromes; split the long layout.md rows?' | On 2026-12-07 the owner chose 'Accept 11; skip the split (Recommended)' |
| D147 | B12g stays as built: `image/heic` is not embeddable, only the major brand counts (an `avif` listed in an `isom` or `mp42` box stays MP4), and a 64-byte head is enough. The question was: 'B12g: `image/heic` not embeddable, only the major brand counts, 64-byte head enough?' | On 2026-12-07 the owner chose 'No, no, enough (Recommended)' |
| D148 | R3 is approved: an agent builds the CI sharding todo now. It adds about 50% more Linux Actions minutes and targets 6 to 8 minutes for a pull request's CI. The question was: 'approve the CI sharding todo (+50% Linux Actions minutes; target a PR's CI of 6 to 8 minutes)?' | On 2026-12-07 the owner chose 'Approve (Recommended)' |
| D149 | R3 starts with three Node shards, then measures. The question was: 'three Node shards or four?' | On 2026-12-07 the owner chose 'Three, then measure (Recommended)' |
| D150 | R3's first step is a measurement on a spike branch, and `hostile.test.ts` is split first if it takes over about 5 minutes alone. The question was: 'measurement step on a spike branch; split hostile.test.ts first if it takes over about 5 minutes alone?' | On 2026-12-07 the owner chose 'Yes to both (Recommended)' |
| D151 | In B13, `tracked` stays as built and its gap is documented, with no rename and no wider wrapping. The question was: 'closed-shadow-root `tracked` only means the lookup was installed: keep and document the gap, rename, or wrap more?' | On 2026-12-07 the owner chose 'Keep and document the gap (Recommended)' |
| D152 | The closed-root lookup stays off the hook object. A frame gets closed roots only through a host-supplied `closedShadowRoot`. The question was: 'lookup not on the hook object, frames get closed roots only through a host-supplied closedShadowRoot?' | On 2026-12-07 the owner chose 'Acceptable (Recommended)' |
| D153 | A host `closedShadowRoot` that returns `null` for a root the tracker knows falls back to the tracker. B13a builds it. The question was: 'host closedShadowRoot returning null for a root the tracker knows falls back to the tracker?' | On 2026-12-07 the owner chose 'Yes, fall back (Recommended)' |
| D154 | When the install finds suspect getters, `Report.shadowRoots` becomes `open-only`. B13a builds it. The question was: 'when the install finds suspect getters, shadowRoots becomes open-only?' | On 2026-12-07 the owner chose 'Yes (Recommended)' |
| D155 | The detail text of `shadow-root-dropped` stays 'shadow roots that could not be read': a loss that makes the file partial. The question was: 'confirm the changed shadow-root-dropped detail text (a loss making the file partial)?' | On 2026-12-07 the owner chose 'Confirm (Recommended)' |
| D156 | B13a adds a shadow tree with attacks on `attachShadow`, `ShadowRoot.host` and `WeakMap` to E10's attack pages, and exercises `snapshot(document, options, hooks)` with `closedShadowRoot` end to end in Chrome. The question was: 'add a shadow tree with attacks on attachShadow, ShadowRoot.host and WeakMap to E10's attack pages, and exercise snapshot with closedShadowRoot end to end in Chrome?' | On 2026-12-07 the owner chose 'Yes, one small todo (Recommended)' |
| D157 | The plan lists the C4 stop `stuck` next to `scroll-limit`, with no loss (D81). The question was: 'list the `stuck` stop in the plan next to `scroll-limit`?' | On 2026-12-07 the owner chose 'Yes (Recommended)' |
| D158 | C4 stays as built: a supplied endpoint skips focus emulation, and a crash during the scroll is named at once. The question was: 'supplied endpoint skips focus emulation; crash during the scroll named at once?' | On 2026-12-07 the owner chose 'Leave both as built (Recommended)' |
| D159 | The README line on scripts-off scrolling is enough for C4. The question was: 'more than the README line on scripts-off scrolling?' | On 2026-12-07 the owner chose 'README line is enough (Recommended)' |
| D160 | A frame whose content the file holds loses nothing: its dropped `src` is no loss, and `reference-dropped` stays for frames whose content was not captured. B14a builds it. The question was: 'B14: the serializer drops the src of every frame it writes and reports reference-dropped (content), so any page with frames is partial; when a frame's content is captured, lose nothing?' | On 2026-12-07 the owner chose 'No loss (Recommended)' |
| D161 | The `captureFrame` request gets a frame identity before C5b relies on it: the parent frame id and the `iframe`'s index. B14a builds it. The question was: 'B14: add a frame identity (for example the iframe's index) to the CaptureFrame request before C5b relies on it' | On 2026-12-07 the owner chose 'Yes, add it first (Recommended)' |
| D162 | A same-origin child frame that breaks a record limit is written as an unreadable frame with a loss, and no longer fails the whole capture with `INVALID_INPUT`. B14a builds it. The question was: 'B14: a same-origin child frame that breaks a record limit fails the whole capture with INVALID_INPUT; write it as unreadable with a loss instead' | On 2026-12-07 the owner chose 'Yes, unreadable with a loss (Recommended)' |
| D163 | `frames-same-origin` keeps its pixel threshold of 0.99 (Linux Chrome scored 0.9918 against 0.999; the cause is unverified), and the cause is looked for later. The question was: 'B14: keep the 0.99 pixel threshold for frames-same-origin (Linux Chrome 0.9918 vs 0.999; cause unverified)' | On 2026-12-07 the owner chose 'Keep 0.99, find the cause later (Recommended)' |
| D164 | B11b: a stylesheet that grows past the 1 MiB limit only when escaped is dropped alone with `style-dropped`, and the pack goes on. This changes the output limit of B11a and D44 for that case. B11g builds it. Reason: one large sheet should not cost the reader the whole page. | On 2026-12-07 the owner decided this (relayed; the option label was not recorded) |
| D165 | B11c: a fragment-only `url()` is accepted only in SVG reference properties (`fill`, `filter`, `mask`, `clip-path`, `marker*`), not in image slots such as `background`. B11h builds it, after B11f, and changes the check of B11c. Reason: a browser may fetch the document itself from an image slot. | On 2026-12-07 the owner decided this (relayed; the option label was not recorded) |
| D166 | B12b: the per-resource fetch deadline in a page is 30 s by default, and a stalled body becomes a failed resource. B12h builds it. Reason: one stalled body should not hold the whole capture. | On 2026-12-07 the owner decided this (relayed; the option label was not recorded) |
| D167 | C5b: a target tree that failed is an error for the capture, not a loss per frame. C5d builds it. Reason: every frame is lost for the same cause, and one error names it. | On 2026-12-07 the owner decided this (relayed; the option label was not recorded) |
| D168 | B13a: a `ShadowRoot.host` getter that the page replaced before a late install keeps `shadow-root-dropped`, and the host's `closedShadowRoot` hook is called with `this` undefined. B13b builds both and adds a Node test of the fallback order. Reason: the first is already safe, and a hook should not depend on the walk's options. | On 2026-12-07 the owner decided this (relayed; the option label was not recorded) |
| D169 | When a todo's pull request passes about 900 changed lines, its Chrome end-to-end tests go to their own pull request. Reason: a review of that size misses things; the tests can follow the code. The rule is in `docs/guidelines/git-workflow.md`. | On 2026-12-07 the owner decided this (relayed; the option label was not recorded) |
| D170 | B12b's questions 1 and 3 to 6 and 8 to 10 stay as built. Questions 2 and 7 are answered by the deadline (D166), and B12h also builds the handle prefix and the hardened fetch stage. Reason: the owner had no objection to the rest. | On 2026-12-07 the owner decided this (relayed; the option label was not recorded) |
| D171 | B11b's questions 3, 5 and 6 are accepted as built. Reason: the owner had no objection. | On 2026-12-07 the owner decided this (relayed; the option label was not recorded) |
| D172 | C5b's questions 2, 3 and 4 are accepted: the loss for a frame that loaded late reuses `wait-timed-out` and `getters-unverified`, the 30 s frame read limit stays until E13 reports, and no loss names a cycle. Reason: no new code is needed, and E13 may change the limit. | On 2026-12-07 the owner decided this (relayed; the option label was not recorded) |
| D173 | C6a, C5a: `packTopFrame` and `captureTopFrame` wire the C6a byte fetcher (`createByteFetcher`) into `pack`, so the Chrome route embeds resource bytes. C6c builds it. Reason: a scorecard on 2026-12-07 found `image` and `srcset` reporting `resource-unreadable` and scoring 0 on resources on the Chrome route (main at 329745b), while the page route embeds them. | On 2026-12-07 the owner chose the option marked (Recommended) |
| D174 | C5c: until C5c is built, a Chrome-route page whose closed shadow roots cannot be read reports `partial` with the existing loss `shadow-root-dropped`, not `complete`. C5e builds it and does not lift the hold on C5c. Reason: `shadow-closed` kept 20% of its text and reported `complete`. The code fits because it already means content was dropped (B13, B13a); C5e checks that the protocol can find the hosts. | On 2026-12-07 the owner chose the option marked (Recommended) |
| D175 | One harness todo, H3, scores the hand-written `lazy`, `shadow` and `state` files on all measures, reads the live reference of `lazy` after scrolling, writes `srcset/saved.html`, and adds the scorecard as a manual script under `scripts/`, outside CI. Scorecard output goes into the docs only when the owner asks. Reason: the scorecard run found three gaps in the harness and had no repeatable script. | On 2026-12-07 the owner chose the option marked (Recommended) |
| D176 | B17a is one small todo that extends D57 and finishes four open items of B17. It adds `authenticity_token`, `csrfmiddlewaretoken`, `PHPSESSID` and `ASP.NET_SessionId` to the token parameters. It removes tokens inside nested addresses in query values. It cleans raw resource handles in stream-fault messages. It adds a Chrome test with a real base URL that carries a user and password (D56). Reason: B17's own record lists them as open. | On 2026-12-07 the owner chose the option marked (Recommended) |
| D177 | C8d, question 1: D124 stands as written. A dead public host that ends as `ERR_SOCKS_CONNECTION_FAILED` counts as `blocked`, like a refused address. The question was: 'Should a dead public host count as blocked? It also ends as ERR_SOCKS_CONNECTION_FAILED, which D124 as written counts as blocked.' | On 2026-12-08 the owner decided this (relayed; the option label was not recorded) |
| D178 | C8b, C8d: the metadata refusal list widens from exact addresses to ranges, in every mode: all of `169.254.0.0/16` and the cloud ranges `fd00:ec2::/32`, `fd20:ce::/32` and `fd00:c1::/32`, with `100.100.100.200` and the other exact addresses kept. It extends D47. C8e builds it. The question was: 'Should the metadata list cover whole /24 ranges? Today it names addresses (carried from C8b).' | On 2026-12-08 the owner decided this (relayed; the option label was not recorded) |
| D179 | B11d: a stylesheet `link` that the browser did not apply (a failed CORS request, or any other reason it has no readable rules) gets its own informational loss code, so the file stays `complete`. B11j builds it and proposes the name `stylesheet-not-applied`; the owner has not confirmed the name. Reason: today it is reported as `resource-unreadable`, which drops content, though nothing the reader saw is missing. The question is the one in B11d's open items: a `link` that failed to load is reported `resource-unreadable`. | On 2026-12-08 the owner decided this (relayed; the option label was not recorded) |
| D180 | C6b, question 1: a cache answer with no `contentSize` goes to the network read first and skips the content read, so a reply too large for one message cannot close the client. C6d builds it. The question is the first in C6b's Open section. | On 2026-12-08 the owner decided this (relayed; the option label was not recorded) |
| D181 | B12d, the hoist: rules hoisted out of shadow roots go in a `style` placed before every document sheet of the frame, so a document rule of the same family and descriptors wins (in CSS Fonts the later rule wins). It replaces the placement after the document's own sheet. It narrows D79: nothing is appended to a document sheet any more, so the step that closes an open sheet first goes; B11a still leaves such a sheet open, and its own element ends with it. B12i builds it. Reason: the first build put hoisted rules last, so they could restyle document text that the live page never restyled. | On 2026-12-08 the owner decided this (relayed; the option label was not recorded) |
| D182 | B12d: the plan drops 'hoist never-loaded fonts'. A font that only a shadow root declares is never loaded by the live page (E1: the engines ignore it), so the used-font filter drops it and the saved file matches the live page. The rest of the hoist stays: a rule that the document or a used shadow font needs still moves. B12i removes the fixture expectations that assumed the hoist. | On 2026-12-08 the owner decided this (relayed; the option label was not recorded) |
| D183 | B12d: when the used-font filter cannot trust Resource Timing (the timeline was cleared, the buffer shrank or is empty, it holds 250 or more entries, or `document.fonts` has not loaded), it keeps the fallback that fetches every font, and notes an informational loss that says the timeline was untrusted, so the file stays `complete`. B12i builds it and proposes the name `font-timeline-untrusted`; the owner has not confirmed the name. | On 2026-12-08 the owner decided this (relayed; the option label was not recorded) |
| D184 | B15a: the `autocomplete` tokens `current-password` and `new-password` count as secret. It extends D58's list (`SECRET_AUTOCOMPLETE`), so a field that holds a revealed password loses its value even with `formText` on. B15c reuses `isSecretField`, so the walker never reads such a field either. B15d builds it. | On 2026-12-08 the owner decided this (relayed; the option label was not recorded) |
| D185 | B15a, question 2: a `state-dropped` note for a removed `data-*` attribute names it only as `data-*`, never by the page-controlled name (40 characters at most), so a page cannot put text in the report through an attribute name. B15d builds it, with the serializer and its tests. Our reading, which the owner may correct: it covers token-like names, the ones D58 removes; other page-chosen attribute names still reach the report, cut to 40 characters. The question was: 'Should a removal note name the data attribute, or only count the removals?' | On 2026-12-08 the owner decided this (relayed; the option label was not recorded) |
| D186 | C6d, question 1: a reported `contentSize` of 0 counts as unknown in `knownContentSize`, because Chrome reports 0 for a revalidated 304 image whose body is not empty. Such an image goes to the network read, so the Chrome case that expected `content` now expects `network`. Question 2 is confirmed: a resource with no size whose network read fails is no longer rescued by the content read, which D180 already accepted. B15d builds it, in its own commit in `packages/cdp`. The question was: 'Should a reported contentSize of 0 count as unknown?' | On 2026-12-08 the owner decided this (relayed; the option label was not recorded) |

D15 to D18 answer four questions asked after the experiments; section 9.3 records each. D20 and D21 answer the questions that E8 and E9 left open; sections 5.2, 5.7 and 9.1 carry the details.

Our reading of D20: the choice includes E8's four hardening changes (section 5.2). Design B (verify the whole bytes) is not built, and the mix of A and B is not chosen. A later owner decision could add a whole-bytes check as a second line.

Our reading of D21: the three classes are a `p` closed by a block (split) and table parts (wrap). The third is an element inside itself or closing its own kind, such as `a`, `form`, `button`, headings, `li`, `dd`, `dt`, `option` and `rt` (split, or retag the node to `span`). The exact tree match is the only gate. The loss codes are `nesting-repaired` and the existing `invalid-nesting-dropped`.

Our reading of D22 to D25, which the owner may correct: D22 to D25 answer four questions asked on 2026-12-05, after E10 and B8.

- **D22 (extended by D38):** the hook saves the getters before page scripts run and exposes one frozen object. On the Chrome route the walk also runs in an isolated world with the saved getters. For late injection the owner accepted the limit, and the report says so with the loss `getters-replaced`, a report field `getters` (`early`, `isolated`, `late-unflagged` or `late-flagged`) and a `frame-unavailable` flag. The pristine frame is not a source of truth. B10 carries the changes. Whether a `late-unflagged` capture may be `complete` was left open here; D41 decided `partial`, and D50 keeps it `complete` when the frame check finds nothing, with the informational loss `getters-unverified`.
- **D23:** B8's types ship with no changeset, and the B9 pull requests and B10 add none. The owner names the point at which core's new surface ships; no todo adds the changeset on its own.
- **D24 (replaced for sheets by B11d, 2026-12-07):** the page and Chrome routes now write every `style` element and linked sheet through the rewriter, with their imports, adopted sheets and `url()` references; only a sheet that cannot be read, or a reference that cannot be kept, is reported. From B9 to B10, every `style` element and attribute is dropped and reported as the loss `style-dropped`. The styles todos of row 11 onward in section 9.2 (B11a to B11e) replace the drop with CSS rewriting. Replaced by [B11b](../todos/done/B11b-serializer-writes-stylesheets.md) for `style` elements and stylesheet records: a record is now written as a `style` element, and only a `style` element with no record and what the rewriter removes still report `style-dropped`. Replaced by [B11e](../todos/done/B11e-inline-style-attributes.md) for `style` attributes: one is now written after the same rewriter.
- **D25:** the defaults are 100,000 nodes, 1 MiB per text node or stylesheet (E4's Workers numbers) and frame depth 8, on every route. The Chrome step overrides them per route once measured. The defaults for `resourceBytes` and `totalBytes` are not decided (decided later: see D29).

Our reading of D26 to D31, which the owner may correct: D26 to D29 answer four questions asked on 2026-12-05, and D30 and D31 four more asked on 2026-12-06, after B9c, B9d, B9e and B9g.

- **D26:** `totalBytes` is a ceiling on the file's embedded bytes. A page that embeds more is refused with `INVALID_INPUT`, as before. A resource that is loaded but unused is discarded and no longer counts, so it can no longer fail the call; `totalBytes` no longer bounds the spool. The spool is bounded only by `resourceBytes` for each resource and by the ceiling of 100,000 frames, resources and chunks, which allows about 24 GiB of chunks. A host that uses `memorySpool()` must bound that itself, and the call is refused for a page over `totalBytes` only after the stream is read.
- **D27:** the classification is one table in core, `LOSS_DROPS_CONTENT` in `losses.ts`, keyed by every loss code, and `pack` derives `status` from it. A resource that is not embedded also makes the file `partial`. Content is lost, so `partial`: `frame-unreadable`, `resource-unreadable`, `element-dropped`, `attribute-dropped`, `reference-dropped`, `media-type-refused`, `foreign-content-dropped` and `invalid-nesting-dropped`. Only reported, so `complete`: `style-dropped` (D24), `state-dropped`, `quirks-mode-changed` and `nesting-repaired`. A code that is not in the table, such as one a route adds, counts as dropping content until someone classifies it. D32, D33 and D162 later changed this list: see them.
- **D27, `nesting-repaired`:** B9g set `partial` for it "as for any loss" (B9c's rule). E9 describes the loss as "a repair that keeps content", reserving `invalid-nesting-dropped` for a node removed. We read the owner's rule with E9: a repair keeps every text node in order and the structure the parser reads, so no content is lost, and the file stays `complete`. One repair does lose something: retagging a link to `span` removes its `href`. The packer then adds a `reference-dropped` loss, so that file is `partial`. A retag of a form inside a paragraph can change what the node does, not what the page says; the loss `detail` names each repair, and the owner may rule that any retag drops content.
- **D27, open, `state-dropped`:** the serializer writes no element state yet, so it notes `state-dropped` for every state record, including a canvas image, whatever `formText` says. We followed the owner's rule and classified the code as informational, so a page whose content is a drawn canvas is `complete` today. Split the code, or classify it as dropping content until state is written, if the owner prefers. Decided: see D33.
- **D27, open:** `element-dropped` and `attribute-dropped` also report scripts, `link`, `template` and `meta` refresh elements and event-handler attributes, which are dropped by policy. We followed the owner's list and classified both codes as dropping content, so a page with a `script` is `partial` today. Splitting each code into a policy loss and a content loss needs the owner's decision. Decided: see D32.
- **D30:** nothing changes in the code. The three rules stay as B9g built them, and the owner may revisit the table case when real pages show how often it occurs.
- **D28:** nothing in the code changes. Sections 5.2 and 5.7 now say what B9d built.
- **D31:** the packer writes frames down to `DEFAULT_FRAME_DEPTH` (8, from D25), and an image in the deepest one is embedded. The offline scan in `packages/harness/src/scan.ts` allowed a depth of 8 but counts a `data:` address as one more level, so it flagged that same image as `nested too deeply`. We aligned them in the scan: its limit is now `DEFAULT_FRAME_DEPTH + 1`, which is 9. We chose the scan's number, not the packer's, because lowering the packer to 7 would change D25's number, and the scan stays fail-closed: it accepts every file the packer releases at the default depth, flags a `data:` address in a ninth frame, and flags frames from the tenth on. The limit bounds the scan's own work; it is not a safety rule, so a plain ninth frame passes. A caller who sets `limits.frameDepth` above 8 can still produce a file that the scan flags; the scan has no option to follow it.
- **D29:** the numbers are `DEFAULT_RESOURCE_BYTES` and `DEFAULT_TOTAL_BYTES` in `limits.ts`. A caller who sets one limit keeps the default for the other. A caller may set either above the default.

Our reading of D32 to D34, which the owner may correct: they answer the three questions D27 left open (the `state-dropped` and `element-dropped` notes above) and the spool question of D26.

- **D32:** the code names are `element-dropped-by-policy` and `attribute-dropped-by-policy`. The old names stay for content, so a report from before the split still reads the same. A drop is policy when the rule exists to keep the file safe or self-contained and a reader of the page would see no difference: a script, a `noscript` and the other scripting fallbacks, `link`, `base`, a `meta` with `http-equiv`, an event handler, a shadow-root declaration, `attributionsrc`, `ping`, a page's own `srcdoc`, the attributes the scaffold's `html` and `head` do not take, and the permissions of an `iframe`. A drop is content when the page showed it or the reader could have: an element with an unknown name, `object`, `embed`, `template`, `frame`, an HTML-namespace `svg` or `math`, a shadow root on a host that cannot hold one, a namespaced, misnamed or repeated attribute, and an `iframe` attribute that is neither allowed nor a permission. We chose `template` as content, although it is inert, because the owner's list for policy did not name it and a wrong policy label would make a lossy file read `complete`. Addresses keep `reference-dropped`, so `src`, `srcset`, `action` and a link that is not kept make a file `partial`, as before. A code with no row in the table still counts as content.
- **D32, `ping` and `srcdoc`:** both were in the address list and reported `reference-dropped`. The owner's list names them as policy drops, so they now report `attribute-dropped-by-policy`.
- **D33:** `LOSS_DROPS_CONTENT['state-dropped']` is `true`. The serializer notes `state-dropped` for each state record it ignores, for each removed secret, and for typed text that `formText: false` leaves out. All of these count as content until the forms todos write state. When the forms and element-state todo (row 9 on forms and canvas in section 9.2) writes state, that todo flips the entry to `false` and reports typed text left out by `formText: false` as the informational loss, as section 5.6 says typed text is saved only with `formText`. A canvas image drawn on the page stays content.
- **D34:** nothing changes in the code. `limits` gets no `spoolBytes`. The core README says that a host that spools in memory must bound it, as D26 describes.

Our reading of D35 to D186, which the owner may correct: the owner answered these questions in prompts on 2026-12-05, after the experiments E11, E12 and C8a, the builds of B10 and C1a, and the review of B11a. D148 to D159 answer twelve questions asked on 2026-12-07 after the reviews of R3, B13 and C4. D160 to D163 answer four more, asked the same day after the review of B14. D164 to D172 answer nine more, asked the same day after the reviews of B11b, B11c, B12b, B13a and C5b.

D173 to D176 answer four more, asked the same day after a scorecard run of the 12 harness fixtures on three routes. Only D35 is recorded word for word among D35 to D52; for those the table states the question and the recommendation the owner accepted. For D53 to D163 the table quotes the label of the option that the owner picked, exactly as the prompt gave it. For D164 to D172 the owner's answers reached us relayed, without the option labels, so the table says so and gives our one-line reason. D173 to D176 are recorded the same way, except that the owner chose the option marked (Recommended); its label text did not reach us. The owner may correct any of it.

D177 to D180 answer four more, given on 2026-12-08 after the reviews of C8d, B11d and C6b. They reached us relayed, without the option labels, and are recorded like D164 to D172. The owner said nothing else on those records, so their other open questions stay open. D179 proposes a loss code name, `stylesheet-not-applied`, that the owner has not confirmed.

D181 to D184 answer four more, given the same day after the reviews of B12d and B15a. They reached us relayed, without the option labels, and are recorded like D177 to D180. The owner said nothing else on those records, so their other open questions stay open (B12d questions 4 to 6, B15a questions 2 to 4, each marked OPEN in the done record). D183 proposes a loss code name, `font-timeline-untrusted`, that the owner has not confirmed.

D185 and D186 answer two more, given on 2026-12-08 after the reviews of B15a and C6d, and recorded like D177 to D180 (relayed, option labels not recorded). D185 answers question 2 of B15a, and D186 answers question 1 of C6d and confirms its question 2. The owner said nothing else on those records, so their other open questions stay open (B15a questions 3 and 4).

- **D35 and D36:** C8b and C8d build design P as the todos proposed. The proxy log names each refusal, because WebSocket, TURN and `loadNetworkResource` raise no Chrome event. A supplied Chrome has no proxy of ours, so C2b sets one per context only when the caller names a proxy that Chrome can reach and has handled WebRTC; without one, `allowPrivateNetwork: false` raises `UNSUPPORTED_OPTION`.
- **D37 and D38:** B11d keeps the CSSOM text and the base rule of E11, and skips the served-text refetch in the synchronous copy; E11's open question about refetching only the sheets that throw stays with B11d. B16 reads canvases as E12 found, and the early hook wraps `getContext` and `attachShadow` as well as saving getters, so B10's hook grows by those two.
- **D39:** nothing changes in the code. Section 6 says that `cdp` re-exports the names, so `node` and `cli` stay within the package-direction check.
- **D40, D41 and D50:** D40 turns a doubt about fidelity into `partial`: B16 adds the loss code `canvas-unreadable` (our proposed name; `LOSS_DROPS_CONTENT` lists it as `true`). D41 did the same for a late walk, but D50 narrows it after the owner saw that every page-route `snapshot()` is a late walk. B10b now keeps a late walk `complete` when its frame check finds nothing and adds `getters-unverified` (our proposed name, `false`, so informational only). A flagged walk stays `partial` through `getters-replaced`. Callers who need proof that the getters were clean use the Chrome step's early hook.
- **D42 to D44:** B11a's three accepted limits. `<` as `\3c` invalidates range queries in media and container rules. A sheet over `RECORD_LIMITS.textLength` after the rewrite is refused with `INVALID_INPUT` (D164 later drops such a sheet alone instead, B11g). B11f, a follow-up, keeps `url(#id)` as written; B11a ([PR #62](https://github.com/permpress/packmein/pull/62)) merges without it.
- **D45:** B9h changes the serializer in core, adds the loss (our proposal: the existing `attribute-dropped-by-policy`, because a browser ignores these attributes on an HTML element, so a reader sees no difference, as D32 requires for a policy drop) and removes the excuse in the B9f fuzz run. B9h built a wider rule than `url(` (a loading function or any character outside plain CSS), and D85 accepts it: read D45 as widened by D85.
- **D46:** B12e builds the poster from the video's current frame when `readyState` is 2 or more and the source is same-origin or CORS. A cross-origin video without CORS keeps today's rule.
- **D47 and D48:** C8b's classifier refuses `169.254.169.254`, `fd00:ec2::254` and `168.63.129.16` whatever the option, so with `allowPrivateNetwork: true` the proxy still runs with only that list. Ports follow Chrome's restricted list (`ERR_UNSAFE_PORT`); D51 applies the same rule to H1's own proxy, which drops its port allow-list.
- **D49:** C2a and C2b bound the frame in bytes before they build the message, and `maxMessageChars` in `@packmein/cdp` stays as a second check.
- **D53 and D54:** B10 stays as built. A script over 1 MiB throws `INVALID_INPUT`, and the `allowBuilds` deny stays. The `cost.ts` change that B10 also made still waits for the owner's nod.
- **D55:** `run` no longer returns every chunk in one evaluate result. B10d keeps the file in the page, returns the report with a chunk count, and hands out one chunk of 8 MiB raw (about 10.7 MiB of text) per evaluate. C5a reads it that way.
- **D56 to D58 and D64:** B17 and B15a split the secrets that no earlier todo owned. B17 cleans addresses, including the user and password that a base URL brings into resolved links, and the frame URL. B15a also removes token-like `data-*` attributes (a name that holds a whole word such as `token`, `csrf` or `secret`) and the text of `contenteditable` elements unless `formText` is true. These last two rules are our proposals for the scope the owner chose. `code`, `key` and `state` stay off B17's list, and callers add names with an option.
- **D59:** B13's report field is our proposal: `shadowRoots`, with `tracked` and `open-only`. A closed root written open reports no loss. B13 built it ([done record](../todos/done/B13-shadow-trees.md)).
- **D60 to D63:** B12a gives the packer both the hash and the type. B12e keeps 25 MiB and always drops `autoplay` and `preload`. B11b keeps `style-dropped` informational.
- **D65:** B18 leaves its hold. B18a builds the first stage, a strict sanitising pass for SVG files in core. The inline SVG stage and the MathML stage are later todos that B18 lists; they are not written, and until the first of them ships a page with inline SVG stays `partial`.
- **D66 to D68:** B12b returns `partial` for a cross-origin image without CORS. `fixture.json` gets its optional `options`. In a page, `formText: true` is `UNSUPPORTED_OPTION`, as section 5.3 says.
- **D69 to D78:** the Chrome step's answers. The version floor is the CI Chrome; `noSandbox` is an explicit option; the command line gains `--help`, `--version` and the scale suffix; a broken cookie promise is a plain failure with exit 1; HTTP 400 and above is `NAVIGATION`; `via` alone flags refetched bytes; profiles are dedicated; Node 26 has its own job; the spool bound is 4 GiB; C10 builds design A only.
- **D84 to D86 and B9j:** D84 settles H1's robots token as `packmein`; D85 accepts the widened B9h rule, so D45's `url(` reading is widened by D85; D86 sends a resource handle in a dropped attribute to `attribute-dropped-by-policy` (B9i). The owner also chose 'Yes, a small todo (Recommended)' for the control-character refusal that predates B9h, so B9j is a new ready todo; D94 accepts its loss code.
- **D79 and D80:** B11a's two open items go to B12d (close the open sheet before hoisting fonts) and B11b (check a handle's context).
- **D81 to D83:** the scroll stop stays a known limit until the real-page run, the eager budget is 1 GiB until the run measures it, and the route keeps `packmein/<version>`. D83 does not allow the live run: C14 still needs the owner's typed yes, with the numbers, and that yes was not given.
- **D99 to D101:** C2d makes `connectEndpoint` require a `/devtools/browser/<id>` path (a page address connected but could not create contexts). D100 keeps the built-in `WebSocket` with its documented 2 s close wait. D101 adds a step to C12 that finds Bun's message ceiling above 40 MiB.
- **D102 and D103:** E14 is a small research todo on a suspected race: the sinkhole lists a connection as refused when it arrives and removes it only when its request names a local origin, so a connection still in its handshake may read as `a connection that named no destination`. It is untested, and E14 depends on B10 only, because B10c (the todo that found the failure) is done only once its pull request merges. D103 keeps B10c's default 60 s session limit, so a session opened with the default can still fail with the browser's message before the 100 s step message appears.
- **D104 and D105:** B10e puts every remaining Chrome test step under the step limit (`snapshot-text.test.ts` and the `evaluateInChrome` calls), and a step that times out closes its browser session instead of leaving Chrome up until the session's limit. It also closes `own` in `verify-browser.test.ts` in a `finally`.
- **D106, D107 and B12f:** B12f lists a resource refused for its type and a resource of 0 bytes in `Report.resources`, with its outcome and the computed `bytes` and `sha256`, and refuses a header `sha256` that is not 64 lowercase hexadecimal characters with `INVALID_INPUT` (D109). A blocked, failed or oversized resource keeps no header values (D107, as B12a built it).
- **D108 and B12g:** B12g scans the compatible brands of an `ftyp` box, so AVIF with a `mif1` major brand and HEIC are told apart from MP4. The sniffer then needs a head longer than 16 bytes.
- **D110:** the hash stays pure JavaScript. Whether `crypto.subtle` is faster is measured in the Workers step (section 8), and no todo is written now.
- **D111 and C3a:** C3a reports a scripts-off page whose body is an empty shell. The exact form (a policy note code or a report field) is our proposal for the owner to confirm.
- **D112 to D116:** C3's user-agent gap for popups and workers stays (D112); the viewport of a prerendered page is a step of C5b (D113); C3's `finalUrl` is cleaned by B17 (D114); the wait defaults and C1c's `stuckMs` of 10 s and 50,000 records stay proposals until C13 (D115); the `open-live` timeout gets no todo unless it shows again (D116).
- **D117 to D121 and B10f:** the owner approved B10f (D117) with a bound of 5 s (D118). A connection that Chrome closes silent stays listed (D119). Callers that discard the list skip the wait, and B10f's steps now say so (D120). No workflow runs E14's delay test on the CI image for now (D121).
- **D122 to D128 and C6a:** C6a's charset rule (header only, D122), its four reads and 1 GiB budget (D123), the miss `size-unknown` for a cache answer (D125), the rule for one address requested twice (D126) and the 24 MiB memory figure (D128) are accepted as built. C8d must map the proxy's refusal signal to `blocked` (D124). C6b rescues the cache answers, C9b carries the miss reasons in its losses (D127), and C10 and C13 measure the memory.
- **D129 to D134 and C5a:** `hook-missing` stays an internal kind (D129). C9b shares the capture's deadline with the pack and the verifier, and adds an abort test inside the verifier (D130, D134). The read and message limits wait for C10 and C13 (D131). A `pushState` is tolerated (D132). C9b and C2c review a registration timeout that leaves an early script (D133).
- **D135 and B8b:** B8b gives the three slow core spool tests a 30 s timeout under Bun and Node, with no behaviour change.
- **D136 and B12f:** B12f adds `refused` to `ResourceOutcome`, and its todo no longer asks the owner to confirm the name.
- **D137 and C3a:** C3a adds the informational loss `scripts-off-empty-shell` (scripts off, a script present, no body text and 5 or fewer elements). The counts stay proposals until C13 checks them.
- **D138 and C9b:** C7a's record asks C9b to take the cookie check and the loss from `launched.cookies`, with an end-to-end test where `cookies-stored` fails a capture. C7a's PR (#87) was not merged when we wrote this, so its notes (D138, D144 to D146) are here and in the C9b and C7b todos only, not in a done record on `main`.
- **D139 to D142 and B10g:** B10g, a new small todo after B10f, lists a connection that cannot be parsed as `an unreadable request` at once (D139), races `refusedConnections` against a lost page (D140) and throws a `RangeError` for a bad `settleMs` (D141). B10f gets none of the extra tests the review proposed (D142).
- **D143 and B8b:** the 25 MiB tests of `pack-limits.test.ts` get the 30 s timeout only if GitHub's Bun run fails on them.
- **D144 to D146 and C7a:** `connectEndpoint` returns the cookie policy when C7b needs it (D144, noted in C7b). C7a keeps no on-disk cookie-store check (D145), its 11 Chrome launches and the unsplit `layout.md` rows (D146).
- **D147 and B12g:** B12g stays as built: `image/heic` is not embeddable, only the major brand counts, and 64 bytes are enough.
- **D148 to D150 and R3:** R3 is approved and an agent builds it now. It adds about 50% more Linux Actions minutes for a pull request's CI of 6 to 8 minutes. It starts with three Node shards and measures first, on a spike branch. If `hostile.test.ts` alone takes over about 5 minutes, it is split first.
- **D151, D152 and B13:** `tracked` keeps its meaning, that the lookup was installed, and B13a documents what it misses. The lookup stays off the hook object, so a frame gets closed roots only through a host-supplied `closedShadowRoot`.
- **D153, D154 and B13a:** a host `closedShadowRoot` that returns `null` for a root the tracker knows falls back to the tracker (D153). Suspect getters at install make `shadowRoots` `open-only` (D154). B13a builds both.
- **D155 and D156:** the detail text of `shadow-root-dropped`, 'shadow roots that could not be read', is confirmed as built. B13a adds a shadow tree with attacks on `attachShadow`, `ShadowRoot.host` and `WeakMap` to the E10 attack pages, and one end-to-end Chrome test of `snapshot(document, options, hooks)` with `closedShadowRoot`.
- **D157 to D159 and C4:** C4's scroll stops are `fits`, `bottom`, `scroll-limit` and `stuck`. A stop leaves unloaded content as a known limit with no loss (D81, D157). C4 stays as built for focus emulation and for a crash during the scroll (D158), and its README line on scripts-off scrolling is enough (D159).
- **D160 to D163 and B14:** B14a built three changes ([done](../todos/done/B14a-captured-frames-lose-nothing.md)). A captured frame, one whose records are written, loses nothing: its `src` is no loss, so a page whose frames are all captured is `complete`, and `reference-dropped` stays for a frame that was not captured (D160; D27 and D32 are unchanged, since only content drops make a file `partial`). A `captureFrame` request carries `parent` and `index` (D161), and C5b matches Chrome frames on them. A same-origin child that breaks a record limit is written unreadable with a content loss, the loss `frame-over-limit` (our name; the owner has not confirmed it), and the capture survives (D162). D163 keeps the 0.99 pixel threshold of `frames-same-origin`; the cause of the Linux score is an open item with no todo yet.
- **D164 to D172 and the reviews of 2026-12-07:** the todos are in `ready/` and listed in section 9.2 and 9.4. D164 changes D44 for a sheet that grows past the limit only when escaped. D165 narrows D43; B11f keeps its work and B11h limits it. D169 is a rule for pull requests, in the git workflow guideline. D171 accepts three B11b answers as built. B11i, R4 and R5 need no owner decision.
- **D173 to D176 and the scorecard run of 2026-12-07:** four ready todos, listed in section 9.2 and 9.4. C6c wires the byte fetcher into the Chrome route (D173). C5e reports `partial` for unreadable closed shadow roots until C5c is built, with no new loss code (D174). H3 closes three harness gaps and adds a manual scorecard script (D175). B17a finishes four open items of B17 (D176). The run used `hand`, `page` and `chrome` at 329745b. The Chrome route also scores 0 on fonts, which B12d owns.
- **D177 to D180 and the owner answers of 2026-12-08:** three ready todos, listed in section 9.2. C8e widens the metadata list to ranges (D178; D177 needs no change, since D124 stands). B11j builds the loss for a stylesheet the browser did not apply (D179) and lists the other open items of B11d. C6d reads a cache answer with no size through the network read first (D180).
- **D181 to D184 and the owner answers of 2026-12-08 (second round):** two ready todos, listed in section 9.2. B12i hoists shadow-root fonts before every document sheet (D181; D79's closing step goes, D79's finding about B11a stays), drops the hoist of never-loaded fonts (D182) and notes `font-timeline-untrusted` when the timeline cannot be trusted (D183). B15d adds `current-password` and `new-password` to the secret `autocomplete` tokens (D184); B15c reuses `isSecretField`, so it needs no change of its own beyond the extended list.
- **D185, D186 and the owner answers of 2026-12-08 (third round):** both are built in the B15d pull request. D185 names a removed `data-*` attribute only as `data-*` in a `state-dropped` note. D186 makes a `contentSize` of 0 count as unknown in `packages/cdp`, so a revalidated 304 image goes to the network read (a separate commit).
- **D97 and D98:** B9j keeps U+FFFD for text, although a form feed in a `pre` was whitespace, and keeps the drop of a link whose `href` starts with a control character, which makes the file `partial`. B9j's record carries the same two notes.
- **D95 and D96:** B9k sends the eleven presentation names on an `iframe` to `attribute-dropped-by-policy`, because a browser ignores them there as on any HTML element, and adds the pack-level test that B9i's record asked for. A page with only these drops stays `complete`.
- **D87 to D94:** the owner's answers to the open items of the C1b and C2a records, the C8d question about popups, and one name check, all on 2026-12-06. D87 keeps `IsolateSandboxedIframes` on in the product, so the launcher of C2a adds no switch for it, C5b reads a sandboxed frame through that frame's own session, and C2b states that a supplied Chrome decides its own isolation. D88 leaves popups and shared workers out of the tree because the proxy of D35 refuses private addresses whatever opens the connection; a test in C8d fails if Chrome starts to attach them. D89 puts `waitingForDebugger` on `Target`. We placed that change in C5b, the only reader of the field, as one step of about 40 lines, instead of a new todo C1d that would need its own review round for a field that nothing else reads. D90 writes the research todo E13 on the Linux `Page.crash` finding. D91 keeps the 2 s close wait of C2a. D92 writes C2c, a small ready todo that should wait for the first real-page run of C14 to show which of its three items matter. D93 makes the harness launcher call the launcher of `@packmein/node`, in C8d. D94 accepts both loss names, so B9j drops its wording of a proposal; the plan's earlier remark on `getters-unverified` (D40, D41 and D50) is settled by it.

Not decided, and still open as of this record: the exit codes for `UNSUPPORTED_OPTION` and for an abort (C11a); the public names of the codes `hook-missing` and `cookies-stored` and the shape of `capture()`'s result (C5a, C7a, C9b); the cookie file format (C7b); how Bun scores (C12); per-route limits after C13; the live run on real pages and the first public release (C14); and E11's open question whether to refetch the sheets that throw, which stays 'recommended, awaiting owner' with B11d.

### Which code each place reports

| Where the serializer drops it | Code | Status |
|---|---|---|
| `script`, `noscript`, `noembed`, `noframes` (E2) | `element-dropped-by-policy` | `complete` |
| `link`, `base` (E2) | `element-dropped-by-policy` | `complete` |
| `meta` with `http-equiv` (E2); a `meta` with `charset` and no `http-equiv` reports nothing, and its other attributes go with it | `element-dropped-by-policy` | `complete` |
| Attribute (in no namespace) that starts with `on`, `shadowroot` or `attributionsrc`, in any letter case; `ping`; `srcdoc` on any element, an `iframe` too | `attribute-dropped-by-policy` | `complete` |
| `fill`, `stroke`, `filter`, `mask`, `clip-path`, `cursor`, `marker`, `marker-start`, `marker-mid`, `marker-end`, `color-profile` on an HTML element, when the value holds a loading function such as `url(` or any character that the scan reads as more than plain CSS (D45, widened by D85; a resource handle in such an attribute reports the same loss, D86, built by B9i, which the name alone decides) | `attribute-dropped-by-policy` | `complete` |
| Any attribute on the root `html` other than a short `lang` and `dir`; any attribute on `head` | `attribute-dropped-by-policy` | `complete` |
| `iframe` attribute `sandbox`, `allow`, `allowfullscreen`, `csp`, `credentialless`, `referrerpolicy`, `loading` (5.7) | `attribute-dropped-by-policy` | `complete` |
| Element name that is not lowercase letters, digits and hyphens | `element-dropped` | `partial` |
| `object`, `embed`, `applet`, `param`, `template`, `frame`, `frameset` | `element-dropped` | `partial` |
| `svg`, `math`, `image`, `mglyph`, `malignmark` in the HTML namespace (E2); `animate`, `animatemotion`, `animatetransform`, `set` in the HTML namespace, where a browser shows their text | `element-dropped` | `partial` |
| Shadow root on a host a parser would not attach one to, an `iframe` or the root `html` included | `element-dropped` | `partial` |
| Attribute in another namespace, with a name outside lowercase letters, digits, `_`, `.` and `-`, or repeated | `attribute-dropped` | `partial` |
| `iframe` attribute that is not allowed, not an address and not a permission, such as `frameborder` | `attribute-dropped` | `partial` |
| Address attributes (`src`, `srcset`, `action`, `data`, and so on) and an `href` that is not kept; not the `src` of a captured `iframe` (D160) | `reference-dropped` | `partial` |
| `style` element with no stylesheet record, a lone resource handle as a `style` attribute, a `style` attribute that is too long once rewritten or that the CSS check refuses after the rewrite, a sheet that no written element or scope took, a `media` that cannot be kept, and what the rewriter removes from a sheet: `@import`, `@namespace`, `@charset`, a legacy loader, a handle that stands where its context does not fit (D24, D63, D80) | `style-dropped` | `complete` |
| A `url()` of a stylesheet that the rewriter neutralized because no route supplied it | `reference-dropped` | `partial` |
| A closed shadow root that the walker's hook or the host's hook could not read, so the root is not recorded (B13). Open roots and closed roots that a hook read are recorded, and add no loss (D59) | `shadow-root-dropped` | `partial` |
| A getter that the page replaced before a late read, or a late read that differs from a fresh frame's (D22) | `getters-replaced` | `partial` |
| Every late walk, flagged or not: its getters were saved after the page's scripts ran and could not be shown clean (D50) | `getters-unverified` | `complete` |
| A control character in a kept attribute value or a text node (every `Cc` character but tab, line feed and carriage return; NUL included): each becomes U+FFFD, one note per value or node | `control-character-replaced` | `complete` |
| State record, any kind (D33) | `state-dropped` | `partial` |
| Element in the SVG or MathML namespace | `foreign-content-dropped` | `partial` |
| Child element of `title`, `textarea` or `iframe` | `invalid-nesting-dropped` | `partial` |
| Resource that failed, is oversized or is blocked; wrong media type; frame with no records | `resource-unreadable`, `media-type-refused`, `frame-unreadable` | `partial` |
| Same-origin frame that breaks a record limit (D162) | `frame-over-limit` (and `frame-unreadable`) | `partial` |
| Quirks mode written as standards; a nesting repair | `quirks-mode-changed`, `nesting-repaired` | `complete` |

Our reading of D7: until legal advice exists, we store no copies of real pages in a shared place and build no sharing of captures between users.

Our reading of D14: the reader app does not join this repository. Where its plan and the "Reader app" gate in section 8 are kept is open.

## 5. The approved design

### 5.1 Each route produces records that one packer turns into a file

Capture routes emit a stream of records: nodes, styles, frozen element state, frames, and resources referred to by handle. Binary data never sits inside a node record; it travels in bounded chunks (D18). One packer rewrites, sanitizes, serializes and verifies. The host supplies hooks to fetch a resource, open a closed shadow root, capture a child frame and turn an element into an image.

| Route | Flow |
|---|---|
| In a web page | Optional early hook, optional scrolling, one synchronous copy of live state, fetch resources, pack, verify |
| Node and Bun | Find or connect to Chrome, new isolated context, attach to every frame, navigate, wait, resolve closed shadow roots, copy state, fetch bytes from Chrome, pack in the host |
| Workers | Acquire Browser Run through its binding, then as above in chunks; spool large resources to object storage; long jobs run on queues |
| Without a browser | Check the address, fetch, decode, parse, discover resources, pack; the file is labelled "static" |
| Supplied HTML | As above, starting from the given HTML, for email and other input without an address |
| Extension | Copy each frame in a content script, fetch in the background, pack and save |

Early hooks run in the page's own script world, so their results are untrusted. Closed shadow roots are resolved before the synchronous copy. Images taken after it are flagged and checked for change.

### 5.2 Nothing is released before verification passes

The packer writes to a spool, verifies the bytes it will write, and fails closed on any script, event handler or remote reference (D15).

| Where the packer runs | Verifier |
|---|---|
| In a web page | The browser's own parser |
| Node, Bun and Workers wherever a Chrome is available, including supplied HTML and upload checks | The parser of that Chrome |
| Wherever no browser is available | A narrow output form that only packmein writes, with its own checker; **shipped only for that form, after the follow-up in the E7 result in section 9.1** |

`parse5`, through `@packmein/html`, may parse input. A `parse5` tree check never releases a file by itself: E2 and E4 slipped active content past checks built on it.

How very large output is verified in a browser: [E8](../research/capture-engine/skeleton-verification.md) verified whole outputs of up to 500 MiB in a Chrome driven from Node, by a page that fetches the bytes from a loopback server; one message of 100 MiB or more hung the driver, and a text over 512 MiB cannot be decoded. The in-page route, Workers and Browser Run are untested, and the Chrome and Workers steps must show them.

**Decided by the owner (D20, design A, from E8):** the packer verifies a skeleton in which each binary resource is a token inside a `data:` address, and then writes the same skeleton with the tokens replaced by base64. The decision includes four hardening changes: a random nonce as the token prefix, an anchored check of each token's position and count, an allowlist scan of loading addresses in the verifier, and E8's attacks added to the hostile cases. The packer does not verify the final bytes. The safety argument rests on base64 changing no parse inside an attribute value, and on that scan. Design B, verify the whole bytes with a cap, is not built. See [B9c](../todos/done/B9c-spooling-packer.md).

Proposed, from E2: verify the encoded UTF-8 bytes, require an exact tree match including each `srcdoc`, and reject closed shadow roots, which `parseHTMLUnsafe` can hide. Under D20, "the encoded bytes" means the skeleton; the tokens are then replaced by base64.

**Decided by the owner (D28):** the browser verifier's scan stays strict. It allows a fragment only on `usemap` and `href`, treats every `style` attribute as a violation (D24 drops all CSS) and bans elements outside HTML and `noscript`. It loosens only with evidence, when the styles todo needs `style` attributes. See [B9d](../todos/done/B9d-browser-verifier.md).

> **Note, 2026-12-06 (B11c):** the verifier's scan accepts a `style` element and a `style` attribute whose text passes `cssViolation` (`packages/core/src/css-check.ts`, an allowlist with its own reader). Any other `style` text is a violation. The serializer still writes no CSS, so no released file changes yet. The decision text above is unchanged.
>
> **Note, 2026-12-07 (B11e):** the serializer now writes a `style` attribute. A string value, or a `{ css }` value of text and handles (a third `AttributeValue` form, accepted for the `style` name only), passes the same rewriter as a sheet, and each handle takes a token written as `url(&quot;data:TYPE;base64,TOKEN&quot;)`. D28 is not reworded: the scan still refuses every `style` text that `cssViolation` refuses.

A caller that streams output receives it only after verification.

### 5.3 The options say what each route cannot do

A route raises `UNSUPPORTED_OPTION` rather than ignoring an option.

```ts
interface CaptureOptions {
  javascript?: boolean                 // true: run page scripts while capturing
  cookies?: 'isolated' | 'off' | { file: string } | { profile: string }  // 'isolated'
  viewport?: { width: number; height: number; scale?: number }           // 1280 x 800
  scroll?: boolean                     // true when driving Chrome, false in a page
  timeouts?: { totalMs?: number; loadMs?: number; settleMs?: number; scrollMs?: number }
  formText?: boolean                   // false
  media?: 'poster' | 'embed'           // 'poster'
  fonts?: 'embed' | 'local' | 'omit'   // 'embed'
  limits?: { resourceBytes?: number; totalBytes?: number; nodes?: number; frameDepth?: number }
                                       // 25 MiB, 200 MiB embedded, 100,000, 8 (D25, D29)
  allowPrivateNetwork?: boolean        // false
  signal?: AbortSignal
}
// @packmein/browser:  snapshot(document, options)
// @packmein/node:     capture(url, options)
// @packmein/workers:  capture(url, env.BROWSER, options)
// @packmein/static:   pack(html, { baseUrl? }) and capture(url, options)
```

| Option | In a page | Driving Chrome | Without a browser |
|---|---|---|---|
| `javascript: false` | Unsupported | Yes (experiment E3) | Always off |
| `cookies: 'off'` | Unsupported | No cookie sent or stored, only in a Chrome that packmein starts | No cookies |
| Cookie file | Unsupported | Yes | Yes |
| Browser profile | Unsupported | Node and Bun only | Unsupported |
| `scroll` | Opt-in, changes the page | Yes | Unsupported |

With `cookies: 'off'`, Chrome sends no `Cookie` header and stores no cookie, for any request or script. packmein writes a profile preference before launch, so page storage and service workers stop working, and the report says so. With a supplied endpoint, including Browser Run, the option raises `UNSUPPORTED_OPTION` until a route is verified there. In a page, fetching without credentials is not cookies off (D17). In a page, `formText: true` raises `UNSUPPORTED_OPTION` (D68).

Saved files never contain scripts, whatever `javascript` is set to. Chrome since version 136 will not be driven on a user's default profile, so `profile` means a dedicated one.

### 5.4 Every capture returns a report, and failures have names

```ts
interface Report {
  status: 'complete' | 'partial'
  route: string; stopReason: string
  url?: string; finalUrl?: string; capturedAt: string; version: string
  resources: { url: string; outcome: 'embedded' | 'failed' | 'blocked' | 'oversized'
               bytes?: number; sha256?: string; via?: string }[]
  losses: { code: string; detail: string }[]
}
```

A file is `partial` when a resource is not embedded or a loss drops content (D27); losses that `LOSS_DROPS_CONTENT` marks as dropping no content, such as `style-dropped`, are listed and keep it `complete`. So do the policy codes `element-dropped-by-policy` and `attribute-dropped-by-policy` (D32), which report drops that the safety rules require; `element-dropped` and `attribute-dropped` now mean page content. `state-dropped` counts as content until state is written (D33). The table under D32 in section 4 gives the code for each drop. A timeout with a usable page gives a partial file. Errors are `INVALID_INPUT`, `UNSUPPORTED_OPTION`, `NO_BROWSER`, `NAVIGATION`, `BLOCKED_ADDRESS`, `TIMEOUT_NO_SNAPSHOT`, `UNSAFE_OUTPUT` and `ABORTED`.

The report holds `url`, `finalUrl` and each resource `url` without credentials and token parameters (section 5.6). A `url` or `finalUrl` that does not parse as an address is left out.

The packer, not the route, owns each resource's `bytes`, `sha256` and media type (D60). It counts and hashes the bytes while it spools them and reads the type from the first 64 bytes. A header that names another type is ignored, and a header `bytes` or `sha256` that differs from the computed value fails the resource with `resource-unreadable`.

### 5.5 The command line mirrors the options

```
packmein <url> -o <file|-> [--no-js] [--cookies isolated|off] [--cookie-file f] [--profile dir]
  [--endpoint ws] [--browser path] [--viewport 1280x800] [--no-scroll] [--timeout 60s]
  [--form-text] [--media] [--fonts embed|local|omit] [--report f.json] [--allow-private-network]
  [--help] [--version]
```

The viewport takes an optional scale: `--viewport 1280x800@2` (D71). `--help` and `--version` print to standard output and exit 0 (D71).

Exit codes: 0 complete, 2 partial, 1 failed, 64 wrong usage.

### 5.6 Safety rules cover input, output and network

- **Policy in every file:** a content security policy that blocks scripts and remote loads. It cannot stop a reader following a link.
- **Secrets, from live state and from markup:** passwords, file inputs, hidden inputs, payment fields, one-time codes and request-forgery tokens are removed. Typed text, including text-area content, is saved only with `formText`. The serializer applies the rule to markup (B15a). It always removes `meta` tokens named `csrf-token`, `csrf-param` or `_csrf` and token-like `data-*` attributes. It removes the text of `contenteditable` elements unless `formText` is on. Each removal is noted as `state-dropped` by name, except that a removed `data-*` attribute is named only `data-*` (D185). The lists are `SECRET_INPUT_TYPES`, `SECRET_AUTOCOMPLETE` (with `current-password` and `new-password` after D184, B15d), `FORGERY_TOKEN_NAMES`, `FORGERY_META_NAMES` and `SECRET_DATA_WORDS` in `packages/core/src/rules.ts`.
- **Addresses:** credentials and known token parameters are removed from the recorded source address and retained links. The list, `TOKEN_PARAMETERS` in `packages/core/src/rules.ts`, holds 27 names, among them `access_token`, `client_secret`, `x-amz-signature` and `jsessionid`. A caller adds names with `PackOptions.tokenParameters` (D57), Every removal adds to one informational loss, `address-cleaned`, whose detail gives names and counts, never values (D64).
- **Limit of the claim:** tests prove planted secrets are removed. Pages may hold other private data, so a logged-in capture is private.
- **Server network access:** every request from Chrome or the packer, including frames and sockets, passes a policy that blocks private and local addresses, also after redirects and name re-resolution. The mechanism chosen in D35, from [C8a](../research/capture-engine/egress-policy.md), is a resolving proxy in front of Chrome that connects only to the address it checked. Known residuals: WebRTC over UDP is stopped only by a Chrome preference, the proxy cannot stop `chrome:` and `file:` navigation (the driver must), and a supplied Chrome has no mechanism without a proxy it can reach (D36). Metadata addresses stay refused whatever the option (D47), and the port policy is Chrome's own (D48). Built in [C8d](../todos/done/C8d-egress-proxy-and-launcher.md): `launchChrome` starts the proxy of `@packmein/node` with Chrome and stops it with the browser; the end-to-end egress tests are [C8c](../todos/ready/C8c-egress-tests.md).
- **Workers:** the research found no documented way to pin a checked address there, and no documented protection by Browser Run. No service captures other people's URLs until egress tests pass.
- **Hosted copies** are served from a separate site with sandboxing headers.
- **Conduct:** no paywall bypass, CAPTCHA solving or crawler impersonation. Automated capture honours robots rules and identifies itself.

### 5.7 The experiments added output rules

These apply to the core (D16). The result pages for [E1](../research/capture-engine/offline-output.md) and [E2](../research/capture-engine/hostile-round-trip.md) give the evidence and the full serializer table.

- Add `x-dns-prefetch-control: off` to every document and frame.
- Remove resource hints, refresh tags, `base`, `ping`, and every `srcset` or `imagesrcset` that is not embedded. An `img` embeds the one image the browser chose (`currentSrc`) as its `src`, and the other candidates, `sizes` and the `source` elements of a `picture` are left out with no loss (B12c).
- Allow a loaded resource only as `data:` on the elements that take it. Ordinary link addresses stay. The verifier's scan is stricter than the first plan text (D28, B9d): a fragment passes only on `usemap` and `href`, any `style` attribute is a violation, an element outside HTML and `noscript` are banned, and `srcset`, `ping` and the like are violations whatever they hold. It loosens only with evidence, when the styles todo needs `style` attributes. B11c has loosened it for `style` text that passes the check in `css-check.ts` (note under D28). Since B11e, the serializer writes `style` attributes, and the serializer itself runs that check on each one and drops an attribute that fails it.
- Move every `@font-face` out of shadow trees (B12d built it, and B12i changed it: one `style` before every document sheet, so document rules win (D181), with the `@media`, `@supports` and `@container` wrappers; `@layer` blocks stay, and identical rules are written once. A font that only a shadow root declares is dropped, not hoisted (D182), and a timeline that cannot be trusted notes the informational `font-timeline-untrusted` (D183)), and rewrite fragment links inside frames to `about:srcdoc#id`.
- Follow E2's serializer table, which includes dropping `noscript` and never writing a closed declarative shadow root. One exception: fragment links inside frames become `about:srcdoc#id`.
- Drop `fill`, `stroke`, `filter` and the other presentation attributes of the plan table when their value holds a loading function such as `url(` or a character that needs a full CSS reading, on an HTML element (D45, widened by D85). A browser ignores them there, and the offline scan reads them as CSS.
- Replace a control character in a kept attribute value or text node with U+FFFD and report `control-character-replaced` (informational), because the offline scan refuses every `Cc` character but tab, line feed and carriage return.
- Where a page holds nesting that HTML cannot express, repair the node and report a loss, then verify again, for three classes only (D21). Repair was untested before E9.
  - E9 result, accepted by the owner (D21): [repair was tested](../research/capture-engine/nesting-repair.md). It is safe when an exact tree match follows each repair. It keeps the page for three classes: a `p` closed by a block, table parts, and an element inside itself or closing its own kind (`li`, `dd`, `dt`, `option`, `rt`). The rest stay refused. The repair loop is todo [B9g](../todos/done/B9g-nesting-repair.md), done on 2026-12-05; a page with nesting outside the three classes is refused.
- Proposed: rerun the comparison between parsers on each Chrome or `parse5` upgrade.

The combined rules have not been tested together in one file.

## 6. The approved tech stack and layout

Versions are those read in December 2026; recheck them when work starts.

| Concern | Choice | Alternative |
|---|---|---|
| Language | TypeScript 7.0, erasable syntax, run directly in development, compiled with `tsc` to publish | TypeScript 6 if a tool needs the compiler interface |
| Runtimes | Node 24 or later, Bun, the Workers runtime | |
| Chrome control | Our own small client for the Chrome DevTools Protocol; Chromium only; no bundled browser | `puppeteer-core` |
| Runtime dependencies | `css-tree` tokenizer in the core (`css-tree/tokenizer` only, in since [B11a](../todos/done/B11a-css-reference-rewriter.md); with `mdn-data` and `source-map-js` it is MIT, CC0 and BSD-3-Clause); `parse5` in `@packmein/html` only, never the sole verifier | None |
| Script injected into pages | esbuild bundle in a generated string module | rolldown |
| Lint and format | Biome | oxlint |
| Tests | `node:test` under Node and Bun; `playwright-core` for browsers; Cloudflare's Vitest plugin | Vitest everywhere |
| Command-line arguments | `util.parseArgs` | commander |
| Repository | One pnpm workspace holding every package | |
| Checks | knip, jscpd, a license allow-list | |
| Release | CI [publishes automatically](../agents/ci-and-release.md) with no per-release approval (our reading of D19), through npm trusted publishing, with Changesets and one shared version. The owner first publishes each package [by hand](../guides/first-publish.md), which trusted publishing needs. Todos: [R1](../todos/done/R1-publishable-core.md), [R2](../todos/done/R2-release-pipeline.md) | Independent versions |

### Packages split by runtime and dependency

The owner chose the `@packmein` scope and a split, and approved the split below. A package exists where the runtime or a dependency differs, so a web page never installs server code.

| Package | Holds | Runs in | Needs | First built in step |
|---|---|---|---|---|
| `@packmein/core` | Record and report types, options, errors, packer, CSS rewriting, verification rules | Anywhere | `css-tree` | In-page core |
| `@packmein/browser` | Page walker, `snapshot()`, the injected script. Exists, private, since [B9d](../todos/done/B9d-browser-verifier.md) with `parseTree` and `verifyBytes`; the walker is not built yet | Web pages | core | In-page core |
| `@packmein/html` | HTML input parsing, and the checker for the narrow form | Node, Bun, Workers | core, `parse5` | Without a browser |
| `@packmein/cdp` | Chrome DevTools Protocol client and capture driver over a supplied connection | Anywhere with a connection | core, browser | Chrome and command line |
| `@packmein/node` | Finding, starting and connecting to Chrome | Node, Bun | cdp | Chrome and command line |
| `@packmein/cli` | The `packmein` command | Node, Bun | node | Chrome and command line |
| `@packmein/workers` | Browser Run connection, spooling to storage | Workers | cdp | Workers |
| `@packmein/static` | Capture without a browser, supplied HTML | Node, Bun, Workers | core, html | Without a browser |

`@packmein/cdp` re-exports the core names that `node` and `cli` need (`packages/cdp/src/reexports.ts`, D39), so the package table gains no core line for `node`.

The test harness is a private package that is never published. The extension joins later as a private package. The reader app will live in its own repository (D14); we propose that it uses the published packages. Nothing is published unscoped.

```
packages/{core,browser,html,cdp,node,cli,workers,static}/   each with src/ and test/
packages/harness/                                           fixtures and offline checks, private
```

`core` imports neither browser nor Node interfaces. Each package declares its allowed imports through its compiler settings, and a check fails on a dependency that points the other way. Create a package only when its step starts.

## 7. Proof comes from a harness that is tested first

Each saved file is opened from disk with the network off and compared with the live page at the moment of capture.

### 7.1 The harness must catch its own blind spots

- (Proposed) It must see requests from every frame. Attaching to each frame target missed loads in E1; disabling sandboxed-frame isolation showed them.
- A request blocked by the file's policy still counts as a failure.
- (Proposed) A static scan of references is the main gate, because runtime signals miss cases. A sinkhole records bare TCP and TLS connections, and the browser's policy messages name what a file's policy blocked.
- Firefox runs with speculative connections restored, which its test build turns off, and its resolver log shows each name it looks up (B6). WebKit has no resolver log, so its name lookups are covered only by the static scan.
- As of 2026-12-03, `dns-prefetch` lookups could not be observed in Chrome 158 behind the sinkhole, so the static scan is their one check. Todo [B6](../todos/done/B6-firefox-and-webkit.md) found none. The records of the [offline run](../todos/done/B4b-offline-browser.md) and its [script and secret checks](../todos/done/B4c-browser-scripts-secrets.md) list other gaps.
- (Proposed) The harness opens a live fixture page behind the same sinkhole, which passes only the fixture server's two addresses on to loopback.
- The reference text and state are read through the browser's debugging interface, not by our walker, so the two do not share blind spots.
- Hand-written correct files must pass every gate. Each planted fault must fail its gate, including faults inside frames and shadow trees.

### 7.2 Gates cover safety, content, appearance and cost

All thresholds are proposals to calibrate against measured noise.

| Measure | Test fixtures | Real pages |
|---|---|---|
| Capture succeeds within 60 s | All | At least 99% |
| Network attempts when opened; scripts; planted secrets | 0 | 0 |
| Visible text kept; no extra text shown; order | 1.000 each | At least 0.995; 0.99; 0.98 |
| Missing visual resources, weighted by area | None | At most 1% |
| Visible boxes within 2 px, by area | All, within 1 px | At least 97% |
| Declared form, dialog, shadow and canvas state | All | Not applicable |
| Pixels that differ | Near zero | At most 1%; above 5% always fails; between needs human review |
| Output size against unique resource bytes | At most 1.6 times plus markup | Reported; median growth over 5% fails a pull request |
| Time and peak memory | Recorded | Paired time over 20% worse fails a pull request |

Each fixture states, for each route, the content expected or the loss that must be reported. A real page passes when its capture is complete and meets every fidelity row. Safety and isolation must hold on every page, including partial ones.

### 7.3 Real test pages start without stored copies

Until legal advice exists, real-page runs load public pages live, keep only addresses and scores, and use openly licensed pages for anything stored. At least 100 pages, each captured three times. SingleFile runs only as a separate program for comparison.

## 8. Each step must pass its gate

| Step | Work | Needs | Gate | Rough size, pull requests |
|---|---|---|---|---|
| Experiments | Section 9, E1 to E4 | Approval to write throwaway code | Each has a recorded result or its fallback | 4 |
| Harness | Stack setup, fixtures, offline checks | E1 (done) | Section 7.1 holds | 9 |
| In-page core | Walker, packer, verifier | Harness, E2, E4 | Fixtures meet their expectations in Chromium; Firefox and WebKit results recorded | 8 to 12 planned; about 30 with the todos of row 11 onward |
| Chrome and command line | Driver for Node and Bun | In-page core, E3 | Fixtures on Node 24, 26 and Bun with nested cross-origin frames; egress tests; stated page sizes verified in Chrome; 60% of real pages pass | 6 to 9 |
| Workers | Browser Run | Chrome step; E5 and E6 results as recorded | Fixtures pass, including cross-origin frames; stated page sizes fit memory; remaining egress cases tested; cost per capture measured; the speed of `crypto.subtle` against the pure SHA-256 measured (D110) | 3 to 5 |
| Without a browser | Static and supplied HTML | In-page core; E7; Chrome step for comparison | Safety and private-network tests; losses against browser capture reported | 4 to 6 |
| Extension | Browser extension | Chrome step | Logged-in pages, closed shadow trees and permissions on each shipped browser | 5 or more |
| Reader app | Needs its own plan | Without a browser, extension | Isolation attacks, offline recovery on phones, deletion; 90% of real pages pass | Sized in its plan |

Sizes are guesses to revise after the harness step. Recommendation: the first usable release follows the Chrome and command line step. A step is done when its gate has dated evidence.

Pull requests run `make ci` and fixtures. Nightly jobs run real pages under Node and Bun. A weekly live run reports drift without blocking.

## 9. Experiments come first, and the first todos follow

### 9.1 Each experiment has a pass condition and a fallback

Experiment code lives on `spike/` branches, is never merged, and records results under `docs/research/`. E1 to E4 need throwaway code, including a serializer for E2 and E4. The owner approved it.

| ID | Question | Passes when | If it fails | Blocks |
|---|---|---|---|---|
| E1 | Do saved files work offline in Chromium, Firefox and WebKit? | Zero requests; fonts, frames and shadow trees render | Change the output form | Harness |
| E2 | Can hostile page structures survive saving and re-reading? | No active content appears | Tighten serializer rules | In-page core |
| E3 | How often can Chrome hand over bytes, with scripts or cookies off? | Share per method recorded; a throwaway isolated-world script still reads the page | Revise the fetch order or options | Chrome step |
| E4 | Can records and `parse5` handle large pages within limits? | Peak memory recorded for stated page, resource and asset sizes | Change the record format before the core fixes it | In-page core |
| E5 | Which protocol methods work on Browser Run, and what does egress allow? | Each needed method answers; private addresses unreachable | Redesign the Workers step | Workers |
| E6 | What is the message size limit there? | A safe chunk size is found | Chunk or storage redesign | Workers |
| E7 | Can a narrow output form, checked without a browser, keep hostile content out? | It accepts every correct case; nothing it releases runs code or makes a request with the file's policy removed; memory recorded | Browserless capture does not ship | Without a browser |
| E8 | Can the packer verify a skeleton with tokens in place of base64 data, and can whole bytes be verified in Chrome? | Nothing the skeleton verifier releases runs code or makes a request once tokens are replaced and the policy removed; the replacer catches lost, repeated, moved and forged tokens; a 200 MiB output verified in Chrome with memory and time recorded | The owner chooses whole-bytes verification with a cap | In-page core |
| E10 | What may the in-page walker trust when a hostile page changed DOM getters before it ran? | The walker reads the true tree for each attack, or fails loudly or flags the tampering; cost on 10,000 nodes recorded | Accept and report the limit | In-page route |
| E9 | Is repairing nesting that HTML cannot express safe and worth it? | Repaired trees re-parse to exactly themselves; no repair changes where code or remote references end up; visible text survives for the classes repaired | Refuse such pages (B9a as drafted) | Repair in the in-page core |
| E14 | Can the harness sinkhole list a connection still in its handshake as refused, and what must its counter do? | A clean page fails under load with `a connection that named no destination`, and a fix brings the count to 0 while a silent connection is still reported | Accept the rate and leave the counter | Harness sinkhole |
| E11 | Where should the walker read a page's CSS from? | One source, the `url()` resolution rule and the cost recorded | The walker reads the CSSOM text as proposed in B11d | B11d, the walker's style reading |
| E12 | What can a page read from a canvas or a video frame? | Readable kinds, blank detection and cost recorded | Canvas capture waits for the Chrome step's hook | Row 11, canvas |
| C8a | Which mechanism keeps Chrome off private addresses? | One design blocks every case on the list on Chrome 158, or the page lists the cases it cannot block | The strongest design found; the plan states the residual cases | Chrome step |

E5 and E6 use the owner's Cloudflare account. Proposed limit: one temporary Worker, about 30 browser sessions, under 2 browser hours and at most $10 extra. Estimated extra cost on the paid plan is nothing. **The owner approved this on 2026-12-03:** "yes, run them".

[Results, 2026-12-03](../research/capture-engine/browser-run-experiments.md), using 12 sessions:

- **E5, partly passed:** every protocol call tried was answered. Direct loopback requests were blocked, and three other private addresses returned 403 from an unidentified source. Rebinding, redirects, private names and subresources are untested.
- **E6, passed for the binding:** 31 MiB messages pass and 33 MiB fail. Read in chunks of 8 MiB or less.
- **Still open:** the connection from outside Cloudflare, and cross-origin frames there.

[E8 result, 2026-12-04](../research/capture-engine/skeleton-verification.md): **partly, with four hardening changes.** The skeleton verifier, with an anchored replacer and a strict scan, released no active file in 131 hand-built attacks, 1,500 generated pages and 6,000 skeleton mutants (34 changed skeletons released, none active), and loads in Chrome 158, Firefox 159 and WebKit 27.2; both E4 bypass inputs are only strings under it. Two findings: a verifier scan that lets any `data:` address through released files that ran code when a serializer was made to write one, and a token prefix of `pmtoken` plus a counter can be forged by text split around a dropped element. Whole output of 500 MiB was verified in Chrome in 9 s; one 100 MiB message hung the driver, and 600 MiB cannot be decoded. **Decided by the owner on 2026-12-05 (D20):** verify the skeleton (design A), with a nonce prefix, an anchored token check and an allowlist scan. Not tested: the in-page route, Workers, real pages and media decoder flaws.

[E10 result, 2026-12-05](../research/capture-engine/clean-getters.md): **partly.** Of 66 hostile pages, naive reads were silently wrong on 25. Getters saved before page code ran, behind a frozen hook object, read the true tree on all 66 in Chrome 158, Firefox 159 and WebKit 27.2 (every attack ran after the hook, so this tests the call and storage rules, not the hook's reach), in 3 to 4 ms on 10,000 nodes; an unfrozen hook was silently replaced by a page in the one Chrome run tried. Saved late, they were wrong on 32 (28 flagged, 4 silent); a pristine frame read the true tree on 50 (late) and was silently wrong on 2, and a capturing `load` listener poisoned it even with its methods saved early. A page using Proxy getters in both realms passed every late check. **Decided by the owner on 2026-12-05 (D22):** save getters at the early hook behind a frozen object, and run the Chrome route's walk in an isolated world. For late injection, report possible tampering with a `getters-replaced` loss, a `getters` report field and a `frame-unavailable` flag. The pristine frame is not a source of truth. Not tested: real libraries and pages, the packer in a poisoned realm, DOM clobbering, injection under CSP, frames the hook does not cover, and extension worlds.

[E14 result, 2026-12-06](../research/capture-engine/sinkhole-handshake-race.md): **partly.** Raw sockets list a connection from arrival until its request is parsed. Chrome opens a third connection per page with no request, which the quiet check cannot wait for. 1,120 natural runs (loads of 6 to 376 on 8 cores) failed 0 times. Holding each handshake back made a clean page fail with the CI message (`openChromeSession` from 1.2 s, `openLivePage` at 4 s), which the CI failures are consistent with but do not prove. A grace period failed 20 of 20. A bounded wait of 5 s before each check passed 35 of 35 runs at handshakes of 2.5 s and 4 s, and failed 1 of 10 at 7 s, past its bound. **Recommended, and approved by the owner on 2026-12-06 (D117 to D121):** [B10f](../todos/done/B10f-sinkhole-waits-for-silent-connections.md). The race errs only toward false failures. Not tested: natural reproduction, the CI image, other pages, other Chrome versions and platforms.

[E11 result, 2026-12-05](../research/capture-engine/css-source.md): **pass; accepted by the owner on 2026-12-05 (D37).** Over 50 pages in Chrome 158, Firefox 159 and WebKit 27.2, the CSSOM `cssText` of each rule with every `url()` resolved against the sheet's own address (the document's `baseURI` for `style` elements and adopted sheets) drew the same pixels as the live page on 45 pages in each engine. The served text did so on 32 (33 in two engines, one a false pass). `cssText` left relative addresses as written. Served text cannot see `insertRule`, CSSOM edits or adopted sheets. A hybrid (served text while it matches the live rules) won two more pages in every engine, both cross-origin sheets with a CORS header but no `crossorigin` attribute, by refetching every linked sheet. Cross-origin sheets without CORS and cross-origin frames cannot be read in a page; the Chrome step must supply them. The route must skip alternate sheets, read an import's `media` from the rule (WebKit leaves the sheet's empty) and wrap `layer()` and `supports()`. Cost: about 30 ms for 28,000 rules and up to 1.4 times the bytes. The strict styles score is 0 of 50 for `cssText`; it reaches the debugger's text on 41 of 50 once both pass through the engine's parser. B11d follows the result; its steps are unchanged except the additions listed there and the styles measure.

[E12 result, 2026-12-05](../research/capture-engine/canvas-and-video-frames.md): **pass; accepted by the owner on 2026-12-05 (D38, D40, D46).** In Chrome 158, Firefox 159 and WebKit 27.2 the saved `toDataURL` read 2D, `bitmaprenderer`, shadow-tree, same-origin-frame and buffer-preserving WebGL canvases, and same-origin or CORS video frames. A canvas tainted by a cross-origin image throws `SecurityError`. A WebGL canvas without `preserveDrawingBuffer` reads blank from the next timer task (WebKit: the next frame), and pixels cannot tell that from a canvas the page left empty; only the context's attributes (recorded by the early hook) can. A 4096 by 4096 `toDataURL` took 0.18 to 0.38 s (median) and blocks the page. Proposed: synchronous read in the walk, the `elementImage` hook for tainted and blank-WebGL canvases, and a risk loss for recorded WebGL canvases without a preserved buffer read after the draw. The owner decided that it does (D40). Not tested: a real GPU, WebGPU, real pages, the MP4 source, packmein's own hook, the public internet.

[C8a result, 2026-12-05](../research/capture-engine/egress-policy.md): **pass for a proxy design, fail for interception** (Chrome 158, macOS, local servers only). A browser-wide resolving SOCKS5 proxy let none of 42 exercised network cases reach the stand-in for a private address (the control reached it on 41); a per-context proxy did the same except WebRTC over UDP, which needs a preference. `Fetch` interception opened TCP connections to the private address on 12 cases, sent requests on 3 and was rebound. a refused tunnel gives `ERR_SOCKS_CONNECTION_FAILED` (a document load may also report `ERR_ABORTED`), and WebSocket, TURN and `loadNetworkResource` raise no event, so refusals are named from the proxy's log. `Page.navigate` loaded `chrome:` and `file:` pages, so the driver must refuse non-http(s) addresses. **Accepted by the owner on 2026-12-05 (D35, D36, D47, D48):** a browser-wide proxy that resolves once, refuses any private answer and connects to the checked address; for a supplied Chrome only a per-context proxy it can reach, with a WebRTC fix. Residual: hints were not exercised, WebRTC UDP needs the preference, and the driver must refuse `chrome:` and `file:`. Not tested: the public internet, real DNS rebinding, TLS through the proxy, Linux, other Chrome versions, a container or VM.

[E9 result, 2026-12-04](../research/capture-engine/nesting-repair.md): **partly.** Of 416 trees a page can hold, 177 re-parse to a different tree in Chrome 158 (Firefox 159 and WebKit 27.2 differ on 3). A loop of serialize, parse and repair reached an exact match on all 177, and on 1,159 of 1,159 random trees, but only a few repairs keep visible text: split for a `p` closed by a block, wrap for table parts, and split the parent or turn the node into a `span` for an element inside itself. In 418 hostile runs with the filter first, nothing reloaded was active; the unfiltered, unverified controls released active content in 25 and 29 runs, which shows the check can see a hole but does not isolate repair. Accepted by the owner on 2026-12-04 (D21): repair those three classes behind the exact match and refuse the rest. Not tested: real pages, repair without a parser, shadow roots and frames, author CSS, and large pages.

[E7 result, 2026-12-04](../research/capture-engine/browserless-verification.md): **passes the stated condition, with limits.** A narrow form with its own checker accepted all 39 correct cases and 20,000 generated pages, rejected 160 of 161 hand-built attacks (the other is plain text), and in thousands of accepted files loaded in Chrome 158, Firefox 159 and WebKit 27.2 nothing ran or made a request. Peak memory was at most 183 MiB at a million nodes and 88 MiB at 200 MiB of output on Node. Not tested: real pages (the form drops SVG, forms, frames and most CSS), deployed Workers, and any proof beyond these tests. The browserless path may ship only for output in this form, with losses reported, after a deployed test and an independent review of the grammar.

[E4 result, 2026-12-03](../research/capture-engine/large-page-memory.md): **partly.** A spooling packer reached 200 MiB of output. Parsing the whole output with `parse5` did not fit large pages, and removing base64 before parsing proved unsafe. The record format changes (D18). Workers limits of 100,000 nodes, and 1 MiB per text node or stylesheet, are provisional until a deployed test. The defaults apply on every route until the Chrome step overrides them per route (D25).

[E2 result, 2026-12-03](../research/capture-engine/hostile-round-trip.md): **partly.** Output from a tightened serializer ran no code and made no requests in Chrome 158. Checks built on `parse5` passed some files that Chrome ran or loaded from. Verification moved to a browser (D15), and E2's serializer rules apply (D16).

[E1 result, 2026-12-03](../research/capture-engine/offline-output.md): **partly.** The output form renders from disk in Chromium, Firefox and WebKit, and is kept with the rules in section 5.7. The policy in each file does not stop every network attempt. Section 7.1 holds proposed harness changes.

[E3 result, 2026-12-03](../research/capture-engine/byte-retrieval.md): byte retrieval and the isolated-world read **pass**; cookies off **partly** passes. On ten public pages Chrome handed over 1,287 of 1,289 measured resources. Section 5.3 holds the cookie definition (D17).

Still **proposed**, from E3 and E4, for the Chrome step's own todos to settle:

- Read bytes when each load finishes, fall back with checks, and flag network re-fetches as possibly different. Built: C6a reads at load and C6b adds the content and network fallbacks, with `via` as the flag (D74).
- With page scripts off, the host drives waiting, because page timers never fired.
- Check markup-bearing data, such as SVG, before encoding it.

### 9.2 The first todos

Rows 1 to 10, E7 and the in-page rows 11 onward have todo files, and B10 is done. Of the follow-ups to done todos, [B10b](../todos/done/B10b-late-unflagged-reports-partial.md) and [B9h](../todos/done/B9h-drop-url-presentation-attributes-on-html.md) are done (B9h in PR #68); [B9i](../todos/done/B9i-handle-in-dropped-attribute-is-policy.md) and [B9j](../todos/done/B9j-control-characters-in-output.md) are done; [B10c](../todos/done/B10c-snapshot-walk-test-never-settles.md) (after B10) is done. The rows 11 onward were written against the walker shape that B10 planned, so revise them if the built shape differs. The harness step closes with row 7.

| Order | Pull request | Proof |
|---|---|---|
| 0 | Run E1 to E4: done | The four result pages |
| 1 | [B1](../todos/done/B1-workspace-and-core.md): pnpm workspace, `core` package, compiler, Biome, real `check-code` | `make ci` |
| 2 | [B2](../todos/done/B2-dependency-gates.md): knip, jscpd, license check in the CI gate | A forbidden license fails |
| 3 | [B3](../todos/done/B3-fixture-server.md): two-origin fixture server and first fixtures | Tests |
| 4 | [B4a](../todos/done/B4a-static-scan.md): static scan; [B4b](../todos/done/B4b-offline-browser.md): offline opening with network checks; [B4c](../todos/done/B4c-browser-scripts-secrets.md): script and secret checks | Each planted fault fails |
| 5 | [B5a](../todos/done/B5a-live-page.md): opening live pages; [B5b](../todos/done/B5b-visible-text.md), [B5c](../todos/done/B5c-text-scores.md), [B5d](../todos/done/B5d-frame-text.md): visible text, text scores, frames; [B5e](../todos/done/B5e-resources.md), [B5f](../todos/done/B5f-layout-boxes.md), [B5g](../todos/done/B5g-pixels.md): resource, box and pixel checks | Correct files pass; each deletion fails |
| 6 | [B6](../todos/done/B6-firefox-and-webkit.md): offline checks in Firefox and WebKit | Correct files pass; gaps listed |
| 7 | [B7](../todos/done/B7-state-and-cost-measures.md): state, size, time and memory measures | Each planted change fails |
| 8 | [B8](../todos/done/B8-record-and-report-types.md): record, report and option types in `core` | Typecheck |
| 8, follow-up | [B8b](../todos/done/B8b-longer-timeout-for-slow-core-spool-tests.md): the slow core spool tests get a 30 s timeout under Bun and Node (D135) | The tests pass under load on both |
| 9 | Serializer and browser verifier, in seven pull requests: [B9a](../todos/done/B9a-serializer-documents.md) documents, [B9b](../todos/done/B9b-serializer-shadow-and-frames.md) shadow roots and frames, [B9c](../todos/done/B9c-spooling-packer.md) spooling packer, [B9d](../todos/done/B9d-browser-verifier.md) browser verifier, [B9e](../todos/done/B9e-hostile-cases.md) and [B9f](../todos/done/B9f-hostile-generated-trees.md) hostile cases, and [B9g](../todos/done/B9g-nesting-repair.md) the nesting repair loop (D21), which needs B9c and B9d | Hostile cases from E2 |
| 10 | [B10](../todos/done/B10-page-walker-and-bundle.md): page walker and injected bundle | First fixture passes |
| 9 and 10, follow-ups | [B9h](../todos/done/B9h-drop-url-presentation-attributes-on-html.md) drops presentation attributes that hold `url(` or other CSS the scan reads, on HTML elements (D45); [B10b](../todos/done/B10b-late-unflagged-reports-partial.md) adds the informational loss `getters-unverified` to a late walk and keeps it `complete` when nothing is flagged (D41, D50); [B9i](../todos/done/B9i-handle-in-dropped-attribute-is-policy.md) reports a resource handle in an attribute that B9h drops as `attribute-dropped-by-policy` (D86); [B9j](../todos/done/B9j-control-characters-in-output.md) replaces control characters in attribute values and text, with the informational loss `control-character-replaced`, so the verifier scan does not refuse the file; [B9k](../todos/ready/B9k-iframe-presentation-attributes-are-policy.md) reports the presentation attributes on an `iframe` as policy drops and tests that such a file is `complete` (D95, D96); [B10c](../todos/done/B10c-snapshot-walk-test-never-settles.md) fixes a harness test file that hung `make ci` (a 60 s whole-session limit, then a page server left listening); [B10e](../todos/ready/B10e-step-timeout-closes-the-browser.md) limits the remaining Chrome test steps and closes the browser when a step times out (D104, D105); [B10d](../todos/ready/B10d-chunked-transfer-from-the-page.md) hands the output out of a page one chunk per evaluate (D55) | Each todo's own tests |
| 11 onward, research | [E11](../todos/done/E11-css-source-in-a-page.md) CSS source in a page; [E12](../todos/done/E12-canvas-and-video-frames-in-a-page.md) canvas and video frames in a page | Results pages |
| Chrome step, research | [E13](../todos/ready/E13-page-crash-on-linux.md): why `Page.crash` on a frame's session shows no crash on the Linux CI runner (D90); it changes how C5b reports a crashed frame | A results page |
| Harness, research | [E14](../todos/done/E14-sinkhole-handshake-race.md): whether a connection in its handshake can read as refused by the harness sinkhole under load (D102); result: partly, see 9.1 | [Results](../research/capture-engine/sinkhole-handshake-race.md) |
| Harness, follow-up | [B10f](../todos/done/B10f-sinkhole-waits-for-silent-connections.md): the sinkhole waits, up to a bound, for silent connections before it reports them; recommended by E14, approved by the owner (D117 to D121) | Sinkhole unit tests |
| Harness, follow-up | [B10g](../todos/done/B10g-sinkhole-unreadable-request-and-bad-settlems.md): a connection whose request cannot be parsed is listed at once, `refusedConnections` races its wait against a lost page, and `settleMs` is range-checked (D139 to D141) | Raw-socket tests and numeric bounds |
| Harness, follow-up | [H3](../todos/ready/H3-scorecard-and-hand-written-fixtures.md): all hand-written fixtures scored on every measure, the `lazy` reference read after scrolling, `srcset/saved.html`, and a manual scorecard script (D175) | The 12 hand-written files score on every measure; the script prints a table |
| CI, follow-up | [R3](../todos/done/R3-shard-the-code-job.md): split the `code` job into a static job, sharded Node tests and a Bun job to cut a pull request's CI from about 15 to 6 to 8 minutes; approved (D148 to D150): three shards, measure first; done, pull request #96 | `gate` fails on a planted failure in each job; the shards' union equals the full test list |
| CI, follow-up | [R4](../todos/done/R4-fix-two-flaky-tests.md): the causes of five flaky tests, fixed without weakening them; [R5](../todos/ready/R5-split-hostile-topics-2-and-refresh-slow-tests.md): `hostile-topics-2.test.ts` split and `SLOW_TESTS` re-measured | Each test passes 50 runs under load; shards within 30 s |
| 11 onward, styles | [B11a](../todos/done/B11a-css-reference-rewriter.md) rewriter, [B11c](../todos/done/B11c-verifier-checks-css.md) verifier check, [B11b](../todos/done/B11b-serializer-writes-stylesheets.md) `style` elements, [B11e](../todos/done/B11e-inline-style-attributes.md) `style` attributes, [B11d](../todos/done/B11d-walker-reads-stylesheets.md) walker, [B11f](../todos/ready/B11f-keep-fragment-url-references.md) fragment-only `url()` kept (D43), [B11g](../todos/ready/B11g-oversized-sheet-is-dropped-alone.md) a sheet over the limit after escaping is dropped alone (D164), [B11h](../todos/ready/B11h-fragment-url-in-svg-reference-properties-only.md) a fragment kept only in SVG reference properties (D165), [B11i](../todos/ready/B11i-e8-css-spike-cases-as-test-rows.md) the 14 E8 CSS cases as test rows | `stylesheet` fixture scores 1 |
| 11 onward, resources | [B12a](../todos/done/B12a-media-type-and-hash-in-packer.md) type and hash in the packer, [B12b](../todos/done/B12b-page-fetch-and-images.md) fetch and images, [B12c](../todos/done/B12c-srcset-and-picture.md) `srcset`, [B12d](../todos/done/B12d-fonts.md) fonts, [B12e](../todos/ready/B12e-media-option.md) media, [B12f](../todos/ready/B12f-list-refused-and-empty-resources.md) refused and empty resources in the report with a strict header hash (D106, D109), [B12g](../todos/done/B12g-avif-and-heic-brand-sniffing.md) AVIF and HEIC brands (D108), [B12h](../todos/ready/B12h-page-fetch-follow-ups.md) a 30 s deadline per resource, prefixed handles and a hardened fetch stage (D166, D170) | `image`, `srcset`, `font` and `media` fixtures |
| 11 onward, shadow trees and frames | [B13](../todos/done/B13-shadow-trees.md), [B14](../todos/done/B14-frames.md) | `shadow-plain`, `frames-same-origin` |
| Shadow trees, follow-up | [B13a](../todos/done/B13a-closed-root-fallback-and-attack-pages.md): a host `closedShadowRoot` that returns `null` falls back to the tracker, suspect getters make `shadowRoots` `open-only`, and shadow-tree attack pages with an end-to-end hook test (D153, D154, D156) | Numeric tests in Chrome |
| Shadow trees, second follow-up | [B13b](../todos/ready/B13b-closed-root-fallback-order-and-this.md): the fallback order tested on Node with a stub, the hook called with `this` undefined, a replaced `ShadowRoot.host` getter keeps `shadow-root-dropped` (D168) | Node stub test and one Chrome row |
| Frames, follow-up | [B14a](../todos/done/B14a-captured-frames-lose-nothing.md): a captured frame loses nothing (its `src` is no loss), a `captureFrame` request carries `parent` and `index`, and a same-origin frame over a record limit is unreadable with a loss (D160 to D162) | Numeric pack-level and Chrome tests |
| 11 onward, forms and canvas | [B15a](../todos/done/B15a-secret-fields-in-markup.md) secrets in markup, [B15b](../todos/ready/B15b-write-form-state.md) writes form state, [B15c](../todos/ready/B15c-walk-form-state.md) reads it, [B16](../todos/ready/B16-canvas-to-image.md) canvas | `forms` and `state` fixtures; planted secrets absent |
| 11 onward, addresses | [B17](../todos/done/B17-source-address-cleaning.md): credentials and token parameters | Planted tokens absent |
| Addresses, follow-up | [B17a](../todos/ready/B17a-address-cleaning-follow-ups.md): four more token names, tokens in nested addresses, clean handles in stream-fault messages, and a Chrome test with a base URL that carries a user and password (D176) | Planted nested tokens absent |
| Styles, follow-up | [B11j](../todos/ready/B11j-stylesheet-follow-ups.md): a stylesheet the browser did not apply gets its own informational loss (D179), and seven open items of B11d | A failed-CORS `link` leaves the file `complete` |
| Chrome step, follow-up | [C6d](../todos/done/C6d-network-read-first-without-content-size.md): a cache answer with no `contentSize` goes to the network read first (D180) | A cache answer of unknown size does not close the client |
| Egress, follow-up | [C8e](../todos/done/C8e-metadata-address-ranges.md): the metadata refusal covers `169.254.0.0/16` and three cloud ranges in every mode (D178) | Each range refused, also with `allowPrivateNetwork` |
| Fonts, follow-up | [B12i](../todos/done/B12i-font-hoist-follow-ups.md): hoisted fonts go before every document sheet (D181), never-loaded fonts are dropped (D182), and an untrusted Resource Timing buffer notes an informational loss (D183) | A document rule beats a shadow rule of the same font; `font-shadow` matches the live page |
| Forms, follow-up | [B15d](../todos/done/B15d-password-autocomplete-tokens.md): `current-password` and `new-password` count as secret (D184); a removed `data-*` attribute is named only `data-*` in a note (D185); a `contentSize` of 0 counts as unknown in the Chrome byte fallback (D186) | A text field with either token loses its value, also with `formText` |
| 11 onward, SVG and MathML | [B18](../todos/ready/B18-svg-and-mathml.md) is decided (D65): a staged path. [B18a](../todos/ready/B18a-sanitise-svg-images.md) sanitises SVG files for `img` and CSS images; inline SVG and MathML are later todos, not yet written | SVG attacks of E2 as images make no request and run no code |

[E7](../todos/done/E7-browserless-verification.md) is done and blocks only the step without a browser, which still needs real-page loss measures.

The owner settled the two choices that row 9 waited on. D20: the packer verifies a skeleton with tokens (design A), with the four hardening changes of [E8](../todos/done/E8-skeleton-verification.md), written into B9a to B9e; the decision is at the top of [B9c](../todos/done/B9c-spooling-packer.md). D21: three nesting classes are repaired in B9g, and every other nesting that HTML cannot express stays refused. B9a to B9f refuse all such nesting, because the repair needs the parser that B9d brings.

The owner settled four more choices on 2026-12-05. D22: B10 builds the early hook, the frozen object and the isolated-world walk, and adds the `getters` report field, the `frame-unavailable` flag and the loss `getters-replaced`. D23: B8's types get no changeset until B9 onward gives them a use. D24: B9 to B10 drop all CSS and report `style-dropped`. D25: one set of limits applies on every route for now, with frame depth 8.

The owner settled thirty-one more choices on 2026-12-05 (D53 to D83), listed in section 4 with the labels the owner picked. The todos they change carry a dated note: B10 and its README (D53, D54, D55, D56), B10d (new, D55), B11a (D42 to D44, D79, D80), B11b (D63, D80), B12a (D60), B12b (D66, D67), B12d (D67, D79), B12e (D61, D62), B13 (D59), B15a (D56, D58, D64), B15c (D68), B17 (D56, D57, D64), B18 and B18a (new, D65), C2a (D69, D70), C3 (D73, D83), C4 (D81), C6a (D82), C6b (D74), C7a (D72), C7b (D75), C9a (D77), C10 (D78), C11a (D71), C12 (D76), C14 and H1 (D83).

On 2026-12-06 the owner settled three more choices (D84 to D86), and chose to write B9j. The todos they change carry a dated note: H1 and C3 (D84), B9h (D85), B9i (new, D86), B9j (new).

On 2026-12-06 the owner settled nineteen more choices (D87 to D105). The todos they change carry a dated note: C2a (D91, D92, D93), C2b (D87, D99 to D101), C5b (D87, D89, D90), C8d (D87, D88, D93), B9j (D94, D97, D98), the B9i record (D95, D96), the C1b record (D87 to D90), C12 (D101), B10c (D103), and the new todos E13 (D90), C2c (D92), B9k (D95, D96), C2d (D99), E14 (D102) and B10e (D104, D105).

On 2026-12-06 the owner settled eleven more choices (D106 to D116), after the reviews of B12a and C3. The todos they change carry a dated note: B12a (D106 to D110), C3 (D111 to D115), C1c (D115), C5b (D113), B17 (D114), and the new todos B12f (D106, D109), B12g (D108) and C3a (D111).

On 2026-12-06 the owner settled nineteen more choices (D117 to D135), after the reviews of E14, C6a and C5a. The todos they change carry a dated note: B10f (D117 to D121), C8d (D124), C6b (D125), C9b (D127, D130, D133, D134), C10 (D128, D131), C13 (D128, D131), C2c (D133), and the new todo B8b (D135). The records of E14, C6a and C5a list the answers.

On 2026-12-07 the owner settled twelve more choices (D136 to D147), after the reviews of B8b, B10f, B12g and C7a. The todos they change carry a dated note: B12f (D136), C3a (D137), C9b (D138), C7b (D144), B8b (D143), and the new todo B10g (D139 to D141).

On 2026-12-07 the owner settled nine more choices (D164 to D172), after the reviews of B11b, B11c, B12b, B13a and C5b. The todos they change carry a dated note: B11f (D165), and the done records of B11a, B11b, B11c, B12b, B13a and C5b point to the new todos B11g (D164), B11h (D165), B12h (D166, D170), B13b (D168) and C5d (D167, D172). B11i, R4 and R5 are new and need no decision.

On 2026-12-07 the owner settled four more choices (D173 to D176), after a scorecard of the 12 harness fixtures on three routes. They are new todos: C6c (D173), C5e (D174), H3 (D175) and B17a (D176). The done records of C5a, C6a, B13a and B17 point to them.

On 2026-12-08 the owner settled four more choices (D177 to D180), after the reviews of C8d, B11d and C6b. They are new todos: C8e (D178), B11j (D179) and C6d (D180); D177 changes nothing. The done records of C8b, C8d, B11d and C6b point to them.

On 2026-12-08 the owner settled four more choices (D181 to D184), after the reviews of B12d and B15a. They are new todos: B12i (D181 to D183) and B15d (D184). The done records of B12d and B15a point to them.

On 2026-12-08 the owner settled two more choices (D185, D186), after the reviews of B15a and C6d. B15d builds both, so it grew beyond D184. The done records of B15a and C6d say which question each answers.

The owner settled eighteen choices earlier the same day (D35 to D52). The todos they change carry a dated note: B10 and B10b (D41, D50), B11a and B11f (D42 to D44), B11d (D37), B12e (D46), B16 (D38, D40), B9h (D45, D85), C1a (D39 and D49), C2a and C2b (D36, D49), C8b to C8d and H1 (D35, D36, D47, D48, D51, D52).

The styles todos of row 11 onward, B11a to B11e, replace the drop of D24, turn the `style` rows of [B9e](../todos/done/B9e-hostile-cases.md) from "absent" into "neutralized", and revisit retagging in [B9g](../todos/done/B9g-nesting-repair.md). B11b does the first two for `style` elements: a repair in a frame that has a `style` element adds "style rules may no longer match" to the `nesting-repaired` detail. B11e replaces the drop of `style` attributes and turns their `B9e` row into "neutralized".

Two harness todos for real pages are on hold until the Chrome and command line step has a route that captures a real page. Its todos exist (section 9.4). H1 waits for C11b and C8c, and H2 for H1: [H1](../todos/ready/H1-real-page-runner.md), the live runner of section 7.3, and [H2](../todos/ready/H2-scheduled-real-page-runs.md), the nightly and weekly runs of section 8. They are not rows above, because they depend on a route that does not exist.

### 9.3 The owner accepted four recommendations after the experiments

All four were asked on 2026-12-03, in one message. The owner's words: "recommendations are good".

| ID | Question | Recommended and accepted | Other choice, and our reading |
|---|---|---|---|
| D15 | How are saved files checked before release? | A browser where one exists; otherwise a narrow form and checker, proven by a new experiment | Keep relying on `parse5`. Reading: browserless capture, including on plain Workers, is less certain and comes later |
| D16 | Adopt the stricter page-writing rules? | Yes, and repair inexpressible nesting with a reported loss | Refuse such pages. Reading: section 5.7 |
| D17 | What does "cookies off" mean? | None sent or stored, set before Chrome starts; unsupported on browsers packmein does not start | Fetch without credentials only. Reading: section 5.3 |
| D18 | How are large pages handled? | Binary data in separate small chunks; Workers limits provisional; ask before any spending on a deployed test | Fix limits now. Reading: sections 5.1 and 9.1 |

E9 result on D16: the repair that D16 recommends was tested. The owner accepted it for three classes only (D21), and B9a refuses everything until B9g builds the repair. See [E9](../research/capture-engine/nesting-repair.md). D16's own wording and the owner's earlier words are unchanged.

### 9.4 The todos of the Chrome and command line step

Written on 2026-12-05, before any of them started. Section 8 guessed 6 to 9 pull requests; sized the way earlier todos turned out (3 to 6 times their plan), the step needs 26. A package exists only when its step starts, so the first todo of each of `@packmein/cdp`, `@packmein/node` and `@packmein/cli` creates it, private until the owner says otherwise (section 6, and `docs/agents/ci-and-release.md`: other manifests stay private). The first release follows this step (section 8) and is the owner's call; no changeset is added (D23).

| Order | Pull request | Proof |
|---|---|---|
| C1a | [C1a](../todos/done/C1a-cdp-client.md): the protocol client over a supplied connection (creates `@packmein/cdp`) | Fake-connection tests on Node and Bun |
| C1b | [C1b](../todos/done/C1b-cdp-targets.md): attach to every frame and worker, isolated contexts | Real Chrome, `frames` fixture |
| C1c | [C1c](../todos/done/C1c-cdp-request-tracking.md): request table across targets | Every subresource of every frame listed |
| C2a | [C2a](../todos/done/C2a-node-find-and-launch-chrome.md): find, version-check and start Chrome over pipes (creates `@packmein/node`) | `NO_BROWSER` cases; no process or profile left |
| C2b | [C2b](../todos/done/C2b-node-connect-to-endpoint.md): connect to a supplied WebSocket endpoint | Browser still running after close |
| C3 | [C3](../todos/done/C3-cdp-navigate-and-wait.md): navigate, wait, scripts off, viewport, timeouts | Slow, endless and failing pages |
| C3a | [C3a](../todos/ready/C3a-scripts-off-empty-shell-note.md): report a scripts-off empty shell (D111) | A scripts-off single-page fixture |
| C4 | [C4](../todos/done/C4-cdp-scroll.md): scroll for lazy content; its stops are `fits`, `bottom`, `scroll-limit` and `stuck`, and none is a loss (D81, D157) | `lazy` fixture |
| C5a | [C5a](../todos/done/C5a-cdp-capture-driver.md): top frame through the injected bundle in an isolated world | `text` fixture equals `saved.html` |
| C5b | [C5b](../todos/done/C5b-cdp-frames.md): child frames, cross-origin ones; [C5d](../todos/ready/C5d-frame-capture-follow-ups.md): a failed tree is an error, cheaper owner lookup, four missing Chrome tests (D167, D172) | `frames` fixture |
| C5c | [C5c](../todos/ready/C5c-cdp-closed-shadow-roots.md): closed shadow roots (on hold for rows 11 onward); [C5e](../todos/done/C5e-report-partial-for-unreadable-closed-roots.md): until it is built, a page with closed roots the route cannot read is `partial` with `shadow-root-dropped` (D174) | `shadow-closed` |
| C6a | [C6a](../todos/done/C6a-cdp-bytes-at-load.md): bytes read when each load finishes; [C6c](../todos/done/C6c-wire-byte-fetcher-into-chrome-capture.md): the Chrome capture uses the fetcher, so resources are embedded (D173) | Byte-equal to the server's files; `image` and `srcset` score 1 on resources |
| C6b | [C6b](../todos/done/C6b-cdp-byte-fallbacks.md): content and network fallbacks, possibly-different flag (`via`, D74) | E3's miss cases |
| C7a | [C7a](../todos/done/C7a-cookies-isolated-and-off.md): cookies `isolated` and `off` | Server sees no cookie with `off` |
| C8a | [C8a](../todos/done/C8a-egress-policy-research.md): research, proxy or interception (a result page) | Table of cases per design |
| C8b | [C8b](../todos/done/C8b-egress-proxy.md): egress address table and checked resolver (design P, D35) | Table and resolver tests |
| C8d | [C8d](../todos/done/C8d-egress-proxy-and-launcher.md): the proxy, launcher flags and `BLOCKED_ADDRESS` mapping | Proxy tests; `frames` loads only with the option |
| C9a | [C9a](../todos/done/C9a-node-spool-and-sinks.md): file spool and sinks | 200 MiB page, no file on failed verification |
| C9b | [C9b](../todos/ready/C9b-node-capture.md): `capture(url, options)` | Fixtures through the route |
| C7b | [C7b](../todos/ready/C7b-cookie-file-and-profile.md): cookie file and dedicated profile | Planted secret never printed |
| C8c | [C8c](../todos/ready/C8c-egress-tests.md): egress tests through the route | One test and one control per case |
| C10 | [C10](../todos/ready/C10-chrome-verification-of-large-output.md): large skeletons verified in Chrome in bounded pieces | 128 MiB, no message over 8 MiB |
| C11a | [C11a](../todos/ready/C11a-cli-arguments-and-exit-codes.md): arguments, usage errors, exit codes (creates `@packmein/cli`) | Fake `capture` |
| C11b | [C11b](../todos/ready/C11b-cli-binary-and-output.md): the `packmein` binary, file and standard output | Fixtures through the command |
| C12 | [C12](../todos/ready/C12-fixtures-on-node-and-bun.md): fixtures on Node 24, Node 26 and Bun | Gate clause 1 |
| C13 | [C13](../todos/ready/C13-stated-page-sizes.md): stated page sizes captured and verified | Gate clause 3 |
| C14 | [C14](../todos/ready/C14-chrome-step-gate.md): the gate, with dated evidence and the real-page run (needs the owner's yes) | Gate clause 4 |
| C2d | [C2d](../todos/ready/C2d-endpoint-requires-browser-path.md): a supplied endpoint must use a `/devtools/browser/` path (D99) | Page and malformed paths refused, no connection opened |
| C2c | [C2c](../todos/ready/C2c-node-launcher-follow-ups.md): pipe write backpressure and piece cap, the next Chrome candidate, a deliberate close (D92). Sequenced after C14 because the first real-page run shows which of the three matter; ready to claim before | Each item's own test |

The order is a dependency order, not a calendar: C8a has no dependency and can start at once, and C1a needs only itself. [H1](../todos/ready/H1-real-page-runner.md) now depends on C11b and C8c, and [H2](../todos/ready/H2-scheduled-real-page-runs.md) on H1, C11b and C8c. C14 depends on H1.

Decisions that need research or the owner before the todo that holds them:

- C3: `wait-timed-out` as a `partial` loss.
- C7b: the cookie file format.
- C9b: error codes for `hook-missing` and `cookies-stored`, and the shape of `capture()`'s result.
- C11a: the exit codes for `UNSUPPORTED_OPTION` and for an abort.
- C12: how Bun scores.
- C13: per-route limits (D25).
- C14: the live run on real pages, and the first release.

The owner answered these on 2026-12-05 and the todos carry the answers: the Chrome version floor and the `noSandbox` option (C2a, D69, D70); HTTP error statuses as `NAVIGATION` and the user-agent token (C3, D73, D83); whether a scroll stop is a loss (C4, D81: a known limit for now); the eager-read budget (C6a, D82); how to flag bytes that may differ (C6b, D74); whether a real profile may be used (C7b, D75); the spool bound (C9a, D77); the Node 26 CI job (C12, D76); the whole-bytes check (C10, D78); the additions to the command line (C11a, D71); and the failure when cookies cannot be kept (C7a, D72). Where the cookie failure gets a public code is still the C9b question above.

Some todos need in-page todos of rows 11 onward that are not written yet: resources, styles, forms (secret removal, plan 5.6), media and fonts. C5b, C5c, C6a, C9b, C12, C13 and C14 name what they need from them; C14 is on hold for the forms todo. Until the forms todo is done, no real page may be captured with this route.

## 10. Risks and questions

| Risk | Mitigation |
|---|---|
| Browser Run lacks a needed method | Calls tried in E5 work; retest frames in the Workers step |
| Large pages exceed Workers memory | Provisional size limits, one set on every route (D25); a deployed test, after a new approval |
| Browserless capture never gets a safe checker | E7 passed its tests with limits (section 9.1). Browser capture routes do not depend on it; the Reader app step, as ordered in section 8, does, and still needs real-page loss measures and a deployed test |
| A server capture reaches a private network | Egress tests gate the Chrome and Workers steps |
| Lower fidelity than SingleFile for a long time | Publish scores; compete on license, embedding and loss reports |
| Copyleft reading weakens the license claim | Proposed safeguards in the source-reading decision; legal advice deferred |

### The owner approved the plan on 2026-12-03

The owner's words: "the plan is approved, we'll use a pnpm workspace, We may proceed with all 4". Our reading (the owner may correct it):

- The design, tech stack, package split and gates are approved; gate values remain starting points to calibrate.
- Dependencies may use MIT, ISC, BSD, Apache-2.0, 0BSD, CC0 and BlueOak licenses. Unlicense or MPL (Mozilla Public License) packages still need a yes.
- WARC and WACZ web archive formats are deferred.
- "All 4" accepts the design approval, the throwaway experiment code, the text and font defaults, and private newsletters before a public directory of publisher links.
- Legal questions stay deferred, and the safeguards in the source-reading decision stay proposed.

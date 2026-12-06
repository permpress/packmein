# Packmein should snapshot once, then pack anywhere

> **Status, as of December 2026:** background for the [v1 plan](../../plans/packmein-v1.md), which wins where they differ. Later experiments tested some open points: [Browser Run](browser-run-experiments.md), [large page memory](large-page-memory.md), [hostile round trip](hostile-round-trip.md), [offline output](offline-output.md), [byte retrieval](byte-retrieval.md), [browserless verification](browserless-verification.md), [skeleton verification](skeleton-verification.md), [nesting repair](nesting-repair.md), [clean getters](clean-getters.md), [CSS source](css-source.md), [canvas and video frames](canvas-and-video-frames.md) and [egress policy](egress-policy.md) and the [sinkhole handshake race](sinkhole-handshake-race.md). A [fact-check log](fact-check-capture-engine.md) covers the claims the plan leans on; other claims, including most legal, archiving and extension-store material, are unchecked. The raw research notes are not in this repository.

**Build packmein as one pure TypeScript packer that turns a neutral "page model plus resource table" into a single script-free HTML file and a loss report.** **Feed it from separate acquisition adapters: a live-DOM walker, a thin Chrome DevTools Protocol (CDP) driver, a static fetch-and-parse path, and later an extension.** That split lets one engine serve a web page, Node, Bun and Cloudflare Workers, because only acquisition differs between them. Chrome capture on Workers needs no third-party browser library, since [raw CDP over the Browser Run binding is officially documented](https://developers.cloudflare.com/browser-run/reference/browser-binding-api/).

The hard problems are rendered state that never reaches markup (shadow roots, constructed stylesheets, canvas, form state, cross-origin frames), page settling, memory limits, and the safety of showing attacker-controlled HTML. SingleFile already solves much of the fidelity problem under AGPL, so packmein's room lies in an MIT licence, embeddability, honest loss reporting and bounded memory. Prove the engine with hard gates (zero offline requests, no active content, no lost text) before chasing pixel scores. The largest unknowns (Browser Run's CDP coverage and message sizes, response-body reliability, offline behaviour of the output across browsers) need experiments before the build plan locks.

**Nothing in this research was tested in a real browser, no capture project was run, and nothing gets built until a build plan is approved.**

## Links, labels and daggers mark how strong a claim is

Statements with a link report what the linked source said when read in late 2026. Words such as "recommend", "propose" and "should", and every threshold or default value without a link, are proposals. A few toolchain facts come from small local experiments during research (Node, Bun, compiler, bundler and parser runs) and carry the label "research experiment". A dagger (†) marks an idea learned by reading copyleft source code. Daggered passages describe ideas in plain language only; no code, comments or internal identifiers were carried over.

## One packer fed by separate acquisition routes serves every runtime

The central design choice is the boundary between getting a page and packing it. Monolith, an actively developed non-AGPL single-file saver, has on its unreleased development branch a library entry. It [accepts what a host application captured and produces the document](https://github.com/Y2Z/monolith/blob/master/src/core.rs). freeze-dry shows the in-page form of the same idea: [clone synchronously, then process only the clone asynchronously](https://github.com/WebMemex/freeze-dry/blob/main/docs/how-it-works.md) with pluggable resource handling. Packmein should go one step further and make the clone a plain-data page model that holds nodes, per-tree stylesheets, frozen element state, frames and resource references.

A live-DOM walker produces it in a browser, a parser produces it without one, and the same rewrite, sanitise and serialise code consumes it.

```mermaid
flowchart LR
  A[In-page walker] --> M[Page model and resource references]
  B[CDP driver: Node, Bun, Workers] --> M
  C[Static fetch and parse] --> M
  D[Extension content scripts] --> M
  F[Host fetcher: bytes, status, headers, privilege] --> P
  M --> P[Packer: rewrite, sanitise, serialise]
  P --> O[Self-contained HTML stream]
  P --> R[Loss and provenance report]
```

The packer needs four host hooks: fetch a resource, resolve a shadow root, capture a child frame, and optionally rasterise an element the page cannot read. Every capture returns both the file and a report listing each resource as embedded, failed, blocked or oversized, which borrows the idea behind [single-file-cli's published manifest](https://github.com/gildas-lormeau/single-file-cli/blob/master/MANIFEST.md). Output should be a stream from the first version. SingleFile's command-line interface (CLI) has had to add [a clearer failure for output too large for one JavaScript string](https://github.com/gildas-lormeau/single-file-cli/releases), and a Worker gets [128 MB of memory per isolate, shared by concurrent requests](https://developers.cloudflare.com/workers/platform/limits/).

Each route sees a different amount of the page, and the report should say which route ran.

| Capability | In a web page | Node or Bun driving Chrome | Workers with Browser Run | Static, no browser | Extension |
|---|---|---|---|---|---|
| Runs page scripts and layout | Yes | Yes | Yes | No | Yes |
| Cross-origin bytes | CORS-approved only | Browser network bytes | Browser network bytes (verify) | Server fetch | Background fetch with host permission |
| Closed shadow roots | Only with an early hook | CDP or early hook | CDP or early hook (verify) | Declarative only, from source | Privileged extension API |
| Cross-origin frames | Placeholder unless a script cooperates | Per-frame CDP sessions | Per-frame CDP sessions (verify) | Fetched as static HTML | Content script in each frame |
| User's logged-in view | Yes | Dedicated profile or imported cookies | Imported cookies only | No | Yes |

### Build order and the contract each phase adds

The agreed order is sound because each phase reuses the one before. Phase 1 fixes the page model, packer and report. Phase 2 adds a CDP driver and CLI. Phase 3 moves that driver to Workers. Phase 4 adds a parser that fills the same model without a browser. Phases 5 and 6 add an extension and a multi-user offline reader on top of the same output contract.

## Phase 1: the in-page core freezes state before it fetches anything

Neither DOM cloning nor `outerHTML` makes a faithful snapshot. `cloneNode` [copies neither listeners added from script nor canvas bitmaps](https://developer.mozilla.org/en-US/docs/Web/API/Node/cloneNode), and the HTML fragment serialiser [drops doctype identifiers](https://html.spec.whatwg.org/multipage/parsing.html#serialising-html-fragments). The core should therefore walk the live tree itself, keep node correspondence in a `WeakMap`, and never write marker attributes into the page. Percy's serialiser, the closest permissive prior art, [stamps live elements before cloning](https://github.com/percy/cli/blob/master/packages/dom/src/serialize-dom.js); packmein can avoid that.

The flow runs in seven stages. An optional early hook, installed before page scripts, records shadow roots, script-created fonts and WebGL contexts. An optional settle pass, which changes the page and so is opt-in in a library context, loads lazy content. A single synchronous task then reads all volatile state into the model, so the page cannot mutate halfway. Asynchronous work fetches stylesheets, fonts, images, sprites and `blob:` URLs under budgets. Rewriting resolves every reference. A sanitising pass runs after all insertions, so imported SVG and frame content is covered.

Serialisation and verification finish the job: reparse the output in an inert document, compare structure, scan for remaining remote references and fail closed if any script survives.

### Rendered state needs one explicit rule per feature

| Feature | Recommended handling | Evidence and caveat |
|---|---|---|
| Doctype and charset | Rebuild the doctype from its name and identifiers, emit none if absent, put `<meta charset="utf-8">` first | The declaration [must fall within the first 1024 bytes](https://html.spec.whatwg.org/multipage/semantics.html#charset) |
| Open shadow roots | Emit declarative `<template shadowrootmode>` from packmein's own serialiser | [`getHTML` is Baseline since September 2024](https://developer.mozilla.org/en-US/docs/Web/API/Element/getHTML) and serves as a cross-check |
| Closed shadow roots | Resolver chain: early `attachShadow` hook, CDP, or extension API; otherwise report the host | Page script cannot discover them; extensions have [`openOrClosedShadowRoot`](https://developer.chrome.com/docs/extensions/reference/api/dom) |
| Custom elements | Mirror `:defined` and `:state()` matches into data attributes and rewrite selectors | Without scripts elements never upgrade; the rewrite is untested |
| Slots with manual assignment | Convert to named assignment with generated names | Manual assignment [needs script](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/template); † SingleFile splits slots to keep order ([source](https://github.com/gildas-lormeau/single-file-core/tree/d6c1b82fd5dfd5d80ca0e16dc8c85b62328880fc)) |
| Images | Freeze to [`currentSrc`](https://developer.mozilla.org/en-US/docs/Web/API/HTMLImageElement/currentSrc); drop `srcset`, `sizes`, `<source>`, `loading` | Keeping all candidates is an option with a byte budget |
| Canvas | Export while live and paint it as the element's background, keeping the `<canvas>` | † Element-preserving approach ([source](https://github.com/gildas-lormeau/single-file-core/tree/d6c1b82fd5dfd5d80ca0e16dc8c85b62328880fc)); tainted canvases [throw](https://html.spec.whatwg.org/multipage/canvas.html#dom-canvas-todataurl), WebGL can [read back blank](https://webglfundamentals.org/webgl/lessons/webgl-tips.html) |
| Video and audio | Current frame or original poster plus a link; media bytes only on opt-in with a cap | MediaSource and protected media cannot be embedded |
| SVG sprites | Import referenced definitions into the same tree scope with prefixed ids | `data:` URLs in `<use>` [are gone from Chrome 120 and Firefox 122](https://unpkg.com/@mdn/browser-compat-data@8.1.11/data.json) and [deprecated](https://developer.mozilla.org/en-US/docs/Web/SVG/Reference/Element/use); Safari never supported them |
| Open dialogs and popovers | Emulate the top layer with CSS and rewrite `:modal` and `:popover-open` | An `open` dialog [is non-modal](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/dialog); test the emulation |
| Scroll, hover, focus | Record as data attributes; drop hover and focus by default | Restoring scroll needs a script or limited CSS; accept top-of-page in v1 |
| Form state | Keep checkbox, radio and select state; typed text only on opt-in; never passwords, files, hidden inputs or payment and one-time-code fields | Hidden input values [appear in markup](https://html.spec.whatwg.org/multipage/input.html#concept-input-value-mode) |

The form-state row settles a real disagreement. The serialisation research proposed capturing typed values by default with an opt-out, which matches how [Monolith writes state while skipping passwords](https://github.com/Y2Z/monolith/blob/master/src/browser.rs). The security research proposed opt-in. **Opt-in wins because saved files get shared and the fidelity cost is small and reportable.**

### CSS is where fidelity is won or lost

The live CSSOM decides what applies, while source text preserves what the author wrote. For each sheet in each tree scope, packmein should keep source text when it still matches the live rules. It should serialise the live rules when script changed them or no source exists. It should fetch or ask the host when a cross-origin sheet refuses to be read. † SingleFile takes this comparison approach ([source](https://github.com/gildas-lormeau/single-file-core/tree/d6c1b82fd5dfd5d80ca0e16dc8c85b62328880fc)).

Percy [compares an inline sheet's live rules with the cloned sheet's rules one by one](https://github.com/percy/cli/blob/master/packages/dom/src/serialize-cssom.js) and re-serialises when the live sheet has more rules or a compared rule differs, which would miss rules deleted from the end. [Adopted stylesheets cascade after document sheets](https://developer.mozilla.org/en-US/docs/Web/API/Document/adoptedStyleSheets), so they become `<style>` elements placed last in each document or shadow template. The proposed `shadowrootadoptedstylesheets` attribute [did not survive spec review](https://github.com/web-platform-dx/web-features/issues/4148); a replacement based on [`<link>` module stylesheets](https://github.com/whatwg/html/pull/12860) is still an open proposal.

Every `url()` resolves against [its own stylesheet's base, and fragment-only references stay local](https://drafts.csswg.org/css-values-4/#relative-urls). `@import` is inlined inside matching media, supports and layer wrappers with cycle protection, because [constructed-sheet parsing removes imports, with only a console warning](https://developer.mozilla.org/en-US/docs/Web/API/CSSStyleSheet/replaceSync). Fonts come next: embed the faces the page loaded or computed styles require, one format each, and hoist them to document level. A [`FontFace` object exposes no source bytes](https://drafts.csswg.org/css-font-loading/#fontface-interface), so script-created fonts need the early hook or a report entry. Keep media and container queries as written so the file stays responsive.

Ship no unused-style or hidden-element removal in the first release. Pruning is how SingleFile gets small files, and its [release notes show a steady run of font and style regressions](https://github.com/gildas-lormeau/single-file-cli/releases) alongside large wins, such as one thread shrinking from [394 MB to 21 MB after shadow-root pruning](https://github.com/gildas-lormeau/SingleFile/releases). † Its pruning amounts to a cascade simulator that must model layers, scoping, nesting and shadow boundaries and keep anything uncertain ([source](https://github.com/gildas-lormeau/single-file-core/tree/d6c1b82fd5dfd5d80ca0e16dc8c85b62328880fc)). Packmein can add staged pruning (unmatched selectors first) once screenshot comparison can catch the damage.

### Frames, fetching and serialisation each have a failure ladder

Same-origin frames are captured depth-first and written as `srcdoc` with `sandbox=""` and their own CSP, never with script permission. Cross-origin and sandboxed frames [cannot be read from the parent](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe), so they need a copy of the walker inside each frame, a nonce-checked message protocol and a deadline. † SingleFile numbers frames hierarchically, has each capture itself, and falls back to inline source markup for silent ones ([source](https://github.com/gildas-lormeau/single-file-core/tree/d6c1b82fd5dfd5d80ca0e16dc8c85b62328880fc)). Without cooperation, packmein keeps the box and links to the original. Treat anything a frame returns as untrusted.

The in-page fetch ladder is memory, then a cross-origin resource sharing (CORS) fetch with same-origin credentials and cache reuse, then a cache-bypassing retry, then the host hook, then a sized placeholder and a report entry. A [`no-cors` response has no readable body](https://fetch.spec.whatwg.org/#concept-filtered-response-opaque), and page CSP can block fetching resources the page itself displayed. Sniff bytes before trusting headers, and reject HTML answers where an image or font was expected. † SingleFile adds referrer reconstruction and a ladder of increasingly privileged fetchers ([source](https://github.com/gildas-lormeau/single-file-core/tree/d6c1b82fd5dfd5d80ca0e16dc8c85b62328880fc)). Never route a privileged fetch through events page script can observe or forge.

The HTML specification warns that [serialising and reparsing can yield a different tree, including injected script](https://html.spec.whatwg.org/multipage/parsing.html#serialising-html-fragments). The serialiser must therefore neutralise `</style` in CSS, remove comments, convert `plaintext` and similar elements, protect leading newlines in `pre` and `textarea`, reject unparseable names, and detect invalid nesting by reparsing. It strips scripts, event handlers, script URLs, refresh and policy metas, `base`, preload and preconnect hints, `integrity`, `nonce`, `ping`, `object`, `embed` and `noscript`, absolutises outbound links and keeps in-page fragments local.

† Replay rewriters add a useful fixture list: commas inside `srcset` URLs, relative `base` elements, entities in attributes, legacy and SVG link attributes, and meta-refresh quoting ([wabac.js](https://github.com/webrecorder/wabac.js/tree/ffd22674359513d2195de936962c8c0c15d4af95), [pywb](https://github.com/webrecorder/pywb/tree/0991c9b422a942ec9baa45a8713a51879225d773)). Immediately after the charset, insert:

```
default-src 'none'; img-src data:; media-src data:; font-src data:;
style-src 'unsafe-inline' data:; frame-src 'self' data:; base-uri 'none'; form-action 'none'
```

This policy blocks script and remote loads, but it [only governs content after the tag](https://w3c.github.io/webappsec-csp/#meta-element). `form-action 'none'` covers form submission; no directive here restricts following a link. Its behaviour with `srcdoc` frames on `file:` pages is unverified. Plain HTML repeats the bytes of reused assets, and base64 [adds a third](https://www.rfc-editor.org/rfc/rfc4648#section-4). Accept that in v1, deduplicate fetches by content hash, and keep a resource table in the model so the reader app and any later archive format can store each asset once.

## Phases 2 and 3: a thin CDP client reaches Chrome and Browser Run

**An own CDP client is justified: capture needs a few dozen methods, and the same driver must run over four transports.** The alternatives are heavier or second-class on this task. [puppeteer-core 26 carries WebSocket and BiDi dependencies and requires Node 22.12](https://registry.npmjs.org/puppeteer-core/latest). Playwright calls its [CDP attach "significantly lower fidelity"](https://playwright.dev/docs/api/class-browsertype). Also, [chrome-remote-interface depends on an old `ws`](https://registry.npmjs.org/chrome-remote-interface/latest). Writing the framing is easy. Browser discovery and cleanup, nested-frame attachment races and settle logic are the real cost and deserve budget.

Hide the protocol behind a narrow send-and-subscribe interface so it runs over the global WebSocket, the Workers binding, an injected Puppeteer or Playwright session, and later `chrome.debugger`.

Target Chromium only. [WebDriver BiDi remains a Working Draft](https://www.w3.org/TR/webdriver-bidi/), and [Puppeteer still defaults to CDP for Chrome](https://pptr.dev/webdriver-bidi). Do not bundle a browser: locate an installed one or accept an endpoint, and pin Chrome for Testing in CI. [From Chrome 136 the debugging port and pipe are ignored for the default profile](https://developer.chrome.com/blog/remote-debugging-port), so the CLI offers a fresh isolated context by default, an imported cookie file, or a dedicated profile the user signs into. The user's everyday session is reachable only through the in-page and extension routes.

### The driven flow attaches before it navigates

The driver creates a browser context and blank target, attaches in flat mode, and on every session enables auto-attach (which [is not recursive across out-of-process frames](https://developer.chrome.com/docs/extensions/reference/api/debugger)), network buffering and the injected isolated-world script before letting the target run and navigating. [Protocol methods](https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/json/browser_protocol.json) cover each step, though several are experimental. The injected walker returns the page model per frame in bounded chunks. The packer then runs in the host, not the page, which avoids CORS, page memory pressure and page CSP.

Bytes come from a ladder: the response body as each load finishes, then the frame's resource content, then a browser-side network load streamed in chunks, then an external fetch flagged as such in the report. Request interception is reserved for bodies that must be streamed, because it stalls every matching request. † Webrecorder's tools show the edge cases worth handling: redirect chains, partial-content responses, "aborted" loads that still have a usable body, stalled transfers detected by lack of byte progress, and fallback fetches that can see different content ([crawler](https://github.com/webrecorder/browsertrix-crawler/tree/819c7c560f505c6775767844e3e4aa83bed298c9)).

A fallback fetch must never forward cookies across origins, and packmein must not clear a user's cache. When body retrieval fails in practice, and with what default buffer sizes, is unmeasured.

### Settle in stages, and name the reason each capture stopped

No single signal means "ready". The notes order the strategies differently, so packmein should adopt one sequence. Wait for parsing, load, and a grace period near half a second. Then wait for network quiet across all sessions, ignoring long-lived connections. Promote lazy attributes and scroll the element that actually scrolls. Wait for network and DOM quiet again, then for fonts and image decoding, and take the snapshot. † The double network-idle wait, per-stage budgets and a recorded completeness level come from [Webrecorder's crawler](https://github.com/webrecorder/browsertrix-crawler/tree/819c7c560f505c6775767844e3e4aa83bed298c9). Percy publishes a permissive precedent with [300 ms DOM stability and a 10 s timeout](https://github.com/percy/cli/blob/master/packages/dom/src/readiness.js).

Scrolling should start with steps just under one viewport, as [Monolith does on its development branch, capped at 30 screens](https://github.com/Y2Z/monolith/blob/master/src/browser.rs). † Webrecorder's behaviours instead take very small frequent steps, wait longer as a page keeps producing content, and stop on stalled position or a changed URL ([behaviours](https://github.com/webrecorder/browsertrix-behaviors/tree/e06b5ec4a13a547de4ace73f8f1f834aba1e8795)). Measure both before fixing the step size. Add explicit caps on steps, height, node count, bytes and time, give every wait a deadline and abort signal, and restore the scroll position. A timeout should yield a partial file with its reason, not an error.

Proposed starting budgets are 60 s total with about 20 s each for load, settle and scroll, close to [Scoop's defaults](https://github.com/harvard-lil/scoop).

Two techniques stay optional. A very tall emulated viewport helps virtualised lists, which unmount off-screen rows: SingleFile's author saved [19 of 252 replies by default and all 252 at 16,000 px](https://github.com/gildas-lormeau/SingleFile/wiki/How-to-save-AI-chat-conversations). † SingleFile also fakes screen dimensions inside the page and replays visibility observers, which requires early injection and careful restoration ([source](https://github.com/gildas-lormeau/single-file-core/tree/d6c1b82fd5dfd5d80ca0e16dc8c85b62328880fc)). Leave that out of v1. Generic clicking, autoplay, site-specific behaviours, bot-challenge evasion and cookie-banner removal also stay out.

### The CLI and the Worker are thin shells over the driver

The CLI takes a URL and output path, exposes viewport, JavaScript on or off, cookie file, profile, endpoint, budgets and a JSON report, and uses distinct exit codes for success, partial capture and failure. JavaScript-off mode relies on [protocol script disabling](https://raw.githubusercontent.com/ChromeDevTools/devtools-protocol/master/json/browser_protocol.json), and whether the isolated-world walker still runs then needs a test.

On Workers, the binding's documented flow is to [acquire a browser, upgrade a fetch to WebSocket and exchange raw CDP messages, with no API token](https://developers.cloudflare.com/browser-run/reference/browser-binding-api/). External clients use a [`wss` endpoint with a bearer token](https://developers.cloudflare.com/browser-run/cdp/). Whether Node's global WebSocket can send that header was not verified, so the Node transport should accept a user-supplied socket factory. Quick Actions are no substitute: the [snapshot endpoint returns rendered content and images](https://developers.cloudflare.com/browser-run/quick-actions/snapshot/), not subresource bytes. Cloudflare's Workers-based browser, Kitesurf, is [beta with no video or WebGL](https://developers.cloudflare.com/browser-run/kitesurf/) and should wait.

Memory and message size shape the Worker design. [Incoming WebSocket messages are capped at 32 MiB](https://developers.cloudflare.com/workers/runtime-apis/websockets/); if that cap covers the binding socket, one base64 body above roughly 24 MiB breaks the connection (undocumented; the [experiments](browser-run-experiments.md) saw a 32 MiB error on the binding). Read large bodies and the page model in chunks, limit concurrency, stream output, and spool resources to [R2 multipart uploads](https://developers.cloudflare.com/r2/objects/upload-objects/) for large pages. Run long captures from Queues or Durable Objects. Require the paid plan, since the free one allows [10 ms of CPU and 50 subrequests](https://developers.cloudflare.com/workers/platform/limits/) and [10 browser minutes a day](https://developers.cloudflare.com/browser-run/limits/).

Paid browser time costs [$0.09 per hour beyond 10 hours a month](https://developers.cloudflare.com/browser-run/pricing/), plus charges for more than 10 concurrent browsers, on top of the [$5 Workers plan](https://developers.cloudflare.com/workers/platform/pricing/). At an assumed 10 s per capture, 100,000 captures cost about $24 in browser time. Browser Run traffic is [always identified as bot traffic](https://developers.cloudflare.com/browser-run/faq/), so some sites will serve it something else.

## Phases 4 to 6: static capture, extension and reader inherit the contract

### Capture without a browser is useful and must be labelled lower fidelity

The static route fetches a URL, decodes it using byte-order mark, headers and early meta, parses it, discovers resources in HTML and CSS, fetches them and packs the result. It cannot see script-rendered content, computed styles, canvas pixels or the browser's image choice, so the report and the file's metadata must say "static".

The notes disagree on parsing. Workers and Bun both provide a streaming [HTMLRewriter](https://developers.cloudflare.com/workers/runtime-apis/html-rewriter/) ([Bun](https://bun.com/docs/api/html-rewriter)), but it exposes no tree, supports limited selectors, is absent from Node and browsers, and [runs handlers sequentially](https://bun.com/docs/api/html-rewriter). **Use [parse5, which targets the WHATWG standard](https://github.com/inikulin/parse5), as the single parser in all server runtimes.** One code path beats two, and the page model needs a tree. It bundled under Workers conditions in a research experiment but has not run inside workerd. Revisit HTMLRewriter only if memory measurements demand streaming. linkedom is larger and [deliberately not spec-exact](https://github.com/WebReflection/linkedom), and a hand-written HTML tokenizer invites conformance bugs.

For CSS, scan with a tokenizer and splice replacements into the original text, which preserves the author's bytes and cannot be defeated by new grammar. [css-tree's tokenizer](https://github.com/csstree/csstree) is the recommended candidate. A research experiment found that css-tree 3.2.1's full parser missed URLs inside some nested rules, while its tokenizer found them in all four test cases. The tokenizer must still handle quoted `url()`, string imports and `image-set()`. [postcss](https://registry.npmjs.org/postcss) becomes worth adding if rule-level pruning arrives. Avoid [lightningcss, which is MPL-2.0](https://github.com/parcel-bundler/lightningcss/blob/master/LICENSE) and rewrites CSS.

Server fetching needs the full defences in the security section below. Workers also allow only [six connections awaiting headers at once](https://developers.cloudflare.com/workers/platform/limits/), so queue fetches instead of fetching inside parser callbacks.

### The extension adds privilege, so it adds care

The Manifest V3 flow is: a content script in every frame runs the walker on the live DOM. The background context fetches cross-origin assets under host permission. An offscreen document in Chrome, or the event page in Firefox and Safari, packs and saves. Content scripts [remain bound by page origin rules](https://developer.chrome.com/docs/extensions/develop/concepts/network-requests), and the same guidance warns against letting them pass arbitrary URLs to a privileged fetcher. Chrome [terminates idle service workers after 30 s](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle), while [Firefox uses event pages](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background), so checkpoint to IndexedDB or the origin private file system and chunk messages.

[Service workers cannot create object URLs](https://developer.mozilla.org/en-US/docs/Web/API/URL/createObjectURL_static), and [Safari lacks the downloads API](https://raw.githubusercontent.com/mdn/browser-compat-data/main/webextensions/api/downloads.json), so saving needs a per-platform route tested on devices.

Request `activeTab` plus optional host permissions at capture time, because [host permissions are often user-revocable](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/host_permissions). Fetch without credentials unless the user chooses otherwise, and keep private and container tabs inside their own storage partition, a leak SingleFile users [reported](https://github.com/gildas-lormeau/SingleFile/issues/1606). Inject nothing until the user acts, since SingleFile's injected scripts [cause CSP reports and make it detectable](https://github.com/gildas-lormeau/SingleFile/issues/1030). That choice trades away early hooks unless the user enables them. [`pageCapture` produces MHTML](https://developer.chrome.com/docs/extensions/reference/api/pageCapture), which reopens only from local files, so it serves as a test comparator and not as output.

Store rules constrain features. Chrome [bans facilitating paywall or login circumvention](https://developer.chrome.com/docs/webstore/program-policies/policies), Mozilla [bans remote code and requires reviewable builds](https://extensionworkshop.com/documentation/publish/add-on-policies/), and Apple [limits media saving, scrutinises web-clipping apps and requires moderation for shared content](https://developer.apple.com/app-store/review/guidelines/).

### The reader app treats the phone as a cache

The multi-user flow is: a signed-in user submits a URL or uploads an extension capture; a queued Worker job captures it; the server stores assets by content hash with the report; the client syncs a copy for offline reading. Offer both the faithful snapshot and a reader view. [Defuddle](https://github.com/kepano/defuddle) (MIT) is the stronger extraction choice, with its asynchronous third-party lookup switched off; [Readability](https://github.com/mozilla/readability) (Apache-2.0) is the conservative one. Sanitise either output.

Quotas are generous, at about [60% of disk per origin in recent Safari and Chromium](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria). Eviction removes whole origins, and with cross-site tracking prevention on, Safari deletes an origin's script-created storage after [seven days of browser use without interaction with it](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria), with [Home Screen web apps counted separately](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/). Keep the server authoritative, request persistent storage, show per-item offline status and sync in the foreground. Secondary sources say iOS still [lacks background sync and share targets](https://progressivewebapps.com/platforms/ios-safari/), which leaves paste, Shortcuts, the extension or a native wrapper for URL submission. Captures must never render on the app's own origin.

## SingleFile sets the bar, and permissive projects supply the parts

SingleFile is the incumbent: about [700,000 Chrome users](https://chromewebstore.google.com/detail/singlefile/mpiodijhokgodhhofbcjdecpffjipkle), a [CLI that injects the same page engine into a headless browser](https://github.com/gildas-lormeau/single-file-cli#introduction), and a very fast release pace through late 2026 ([releases](https://github.com/gildas-lormeau/SingleFile/releases)). Its defaults [remove scripts](https://github.com/gildas-lormeau/SingleFile/blob/main/faq.md) and prune for size, and it offers HTML, ZIP and self-extracting formats. † Its command line exposes roughly 170 options ([source](https://github.com/gildas-lormeau/single-file-cli/tree/e650e73d13afd8e2fb849a2d9b396b85eb0bf477)). Packmein should offer a few presets, a selector filter and before-read and after-serialise hooks, keeping naming, destinations and crawling outside the engine. Recurring complaints include [freezes on heavy sites](https://github.com/gildas-lormeau/SingleFile/issues/1437), [very large output](https://github.com/gildas-lormeau/SingleFile/issues/1088) and lost interactivity; the author explains that [running program state cannot be serialised](https://github.com/gildas-lormeau/SingleFile/discussions/1942).

Many older complaints may be fixed, so compare against current releases only. The one comparison found is [run by a competing vendor](https://copyanysite.com/alternatives/singlefile-alternatives/) on eight pages, where SingleFile averaged 87.93% pixel similarity and left no remote requests; it proves little.

Self-extracting ZIP output is a poor first target. The format must recover its own bytes because [reading itself fails from `file://` outside Firefox](https://github.com/gildas-lormeau/Polyglot-HTML-ZIP-PNG/blob/main/SUMMARY.md). † The recovery machinery is most of its complexity ([source](https://github.com/gildas-lormeau/single-file-core/tree/d6c1b82fd5dfd5d80ca0e16dc8c85b62328880fc)). Plain script-free HTML should be canonical.

### Permissive projects can be borrowed from, copyleft ones only studied

| Project | Licence | What to take | How |
|---|---|---|---|
| [@percy/dom](https://github.com/percy/cli/blob/master/packages/dom/LICENSE) | MIT, per package | CSSOM and adopted-sheet order, canvas and video handling, input state, frame depth caps, readiness presets, [closed-root discovery over CDP](https://github.com/percy/cli/blob/master/packages/core/src/closed-shadow.js) | Reimplement; keep notices for any copied code |
| Monolith | [CC0 at v2.12.0](https://github.com/Y2Z/monolith/blob/v2.12.0/LICENSE), [0BSD on master](https://github.com/Y2Z/monolith/blob/master/LICENSE) | [CSP-aware inlining](https://github.com/Y2Z/monolith/blob/master/src/csp.rs), browser-like request rules, recursion limits, charset handling, real-scroller scrolling | Port logic to TypeScript; pin the commit |
| [freeze-dry](https://github.com/WebMemex/freeze-dry/blob/main/Licence) | Unlicense | Pipeline shape, [URL attribute tables and CSS link tests](https://github.com/WebMemex/freeze-dry/tree/main/src/resource/links) | Port after checking against current HTML; dormant since 2022 |
| [rrweb-snapshot](https://github.com/rrweb-io/rrweb) | MIT | Stylesheet stringification, [sandboxed rebuild rule](https://github.com/rrweb-io/rrweb/blob/main/packages/rrweb-snapshot/src/rebuild.ts) | Borrow helpers; its replay model does not fit |
| [snapDOM](https://github.com/zumerlab/snapdom/blob/main/src/modules/fonts.js) | MIT | Used-codepoint font selection, engine pitfalls | Ideas; keep lossy defaults out |
| [Scoop](https://github.com/harvard-lil/scoop) | MIT | Budgets, network policy, provenance | Design reference; audit dependencies, which include AGPL behaviours |
| [abx-plugins](https://github.com/ArchiveBox/abx-plugins) | MIT | Page preparation and [MHTML capture](https://github.com/ArchiveBox/abx-plugins/tree/main/abx_plugins/plugins/chrome_mhtml) | Reference; wrapped tools carry their own licences |
| [Defuddle](https://github.com/kepano/defuddle), [Readability](https://github.com/mozilla/readability) | MIT, Apache-2.0 | Reader view | Optional dependency |
| [warcio.js](https://github.com/webrecorder/warcio.js), [js-wacz](https://github.com/harvard-lil/js-wacz), [zip.js](https://github.com/gildas-lormeau/zip.js) | MIT, MIT, BSD-3-Clause | WARC, WACZ, ZIP | Optional, later |
| [DOMPurify](https://github.com/cure53/DOMPurify/blob/main/README.md) | MPL-2.0 or Apache-2.0 | Extra sanitising of untrusted fragments | Optional, under Apache-2.0 |
| [SingleFile](https://github.com/gildas-lormeau/SingleFile#license), core, CLI | AGPL | Behaviour and †ideas | Never copy, port or depend |
| [pywb](https://api.github.com/repos/webrecorder/pywb), [warcprox](https://github.com/internetarchive/warcprox), [wombat](https://github.com/webrecorder/wombat), [wabac.js](https://api.github.com/repos/webrecorder/wabac.js), Browsertrix tools, replayweb.page | GPL or AGPL | †Ideas on settling, scrolling, capture and URL traps | Never copy or depend |
| [Karakeep](https://github.com/karakeep-app/karakeep), [Linkwarden](https://github.com/linkwarden/linkwarden), [Omnivore](https://github.com/omnivore-app/omnivore), [WebScrapBook](https://github.com/danny0838/webscrapbook) | AGPL; WebScrapBook MPL-2.0 | Product patterns | Documentation only |

[Karakeep](https://github.com/karakeep-app/karakeep) and Linkwarden both preserve pages [with Monolith](https://docs.linkwarden.app/self-hosting/environment-variables), which suggests demand for a JavaScript engine that renders and packs in one pass.

### Clean-room handling needs a recorded rule

Copyright [does not extend to ideas or methods of operation](https://www.law.cornell.edu/uscode/text/17/102), while AGPL treats [copying or adapting the work as modification](https://www.gnu.org/licenses/agpl-3.0.html) and requires network users of modified versions to be offered source. The project's licence decision already bars copying, porting or depending on GPL and AGPL code. The owner has since allowed reading such source to borrow ideas. The [source-reading decision](../../decisions/0003-read-copyleft-source-for-ideas.md) replaced earlier guidance that forbade reading SingleFile's core.

Propose this procedure: readers of copyleft source write plain-language notes and do not write the corresponding engine code. Implementers work from those notes and web specifications without opening the repositories. Every borrowing is logged with its origin, and tests are written independently. Whether that suffices is a question for a lawyer.

## The Internet Archive records traffic, while packmein freezes a view

Web archiving mostly records network exchanges and replays them later. The Internet Archive's classic crawler, [Heritrix](https://raw.githubusercontent.com/internetarchive/heritrix3/master/README.md) (Apache-2.0), runs a URL frontier through [fetch and extraction chains](https://heritrix.readthedocs.io/en/latest/operating.html), observes scope rules and per-host politeness, and now has an [optional browser processor with scroll and pagination behaviours](https://heritrix.readthedocs.io/en/latest/configuring-jobs.html). [Brozzler](https://github.com/internetarchive/brozzler) drives real Chrome while [warcprox](https://github.com/internetarchive/warcprox), a man-in-the-middle proxy, writes every exchange and deduplicates by payload digest.

Save Page Now is an [asynchronous job service](https://docs.google.com/document/d/1Nsv52MvSjbLb2PCpHlat0gkzw0EvtSgpKHu4mk0MnrA/mobilebasic): a submitted URL returns a job id, and a probe picks plain fetch or headless browser. Behaviours run for 5 s by default (30 s maximum). Redirects, resource sizes and total time are capped, and a recent capture can be reused. Its public document states inconsistent limits, so treat the numbers as indicative.

The storage format is [WARC](https://iipc.github.io/warc-specifications/specifications/warc-format/warc-1.1/), a series of typed records (request, response, resource, metadata, revisit and others), usually compressed record by record. A [CDXJ index](https://specs.webrecorder.net/cdxj/0.1.0/) sorts captures by transformed URL and timestamp, and [WACZ](https://specs.webrecorder.net/wacz/1.1.1/) zips records, index, page list and hashed manifest for range-request access, with [optional signing](https://specs.webrecorder.net/wacz-auth/0.1.0/). Replay serves captures under timestamped URLs and [rewrites HTML, CSS and headers while wrapping JavaScript](https://pywb.readthedocs.io/en/latest/manual/rewriter.html) so scripts believe they are on the original site.

The Wayback Machine [redirects to the nearest capture](https://www.securitee.org/files/kirchner_power_ccs2025.pdf), and client-rendered pages can mix moments: one study found [almost 15,000 CNN captures whose HTML and story data differed by more than two days](https://arxiv.org/abs/2305.01071). Webrecorder replays [entirely in the browser through a service worker](https://replayweb.page/docs/embedding/), and Harvard's Scoop records with [Playwright and its own proxy, keeping derived artefacts separate from raw exchanges](https://github.com/harvard-lil/scoop).

| Aspect | Record and replay | Packmein's rendered snapshot |
|---|---|---|
| Opening | Needs replay software | Any modern browser, from disk |
| Evidence value | Raw exchanges, digests, signing | A derived rendering, not proof of server output |
| Interactivity | Largely kept, with gaps | Mostly lost; CSS behaviour survives |
| Failure mode | Unrecorded or nondeterministic requests | State that serialisation cannot express |
| Viewing risk | Runs untrusted script | Script-free under a restrictive policy |

**Keep the rendered snapshot as the product and borrow the archive field's discipline**. That means layered budgets, bytes captured in one session, a digest and status per asset, a provenance block (original and final URL, time, engine version, viewport, options, failures). It also means derived artefacts kept distinct and automated replay checks. Deduplicate only within a file; archive-style [revisit records create dependencies on other captures](https://webrecorder.net/blog/2026-04-09-deduplication/). Add WARC or WACZ later as optional output where real network bytes exist. An in-page capture sees decoded bodies and filtered headers, so it may write `resource` records but should not claim `response` records.

SingleFile itself says [professional archivists prefer WARC tools](https://github.com/gildas-lormeau/SingleFile/blob/main/faq.md). Workers compatibility of warcio.js is undocumented.

## A lean TypeScript stack keeps one package honest

| Concern | Recommendation | Reason and alternative |
|---|---|---|
| Language and compiler | [TypeScript 7.0.2](https://registry.npmjs.org/typescript), plain `tsc` for publishing | 7.1 is [in beta](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1-beta/); [7.0 lacks a programmatic API](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/); alternative tsdown |
| Source style | Erasable syntax and explicit `.ts` imports, run directly in development | [Node strips types but refuses TypeScript under `node_modules`](https://nodejs.org/docs/latest-v24.x/api/typescript.html), so publish compiled JavaScript |
| Runtimes | Node 24 and 26, Bun, workerd; `engines` node 24 or later | [Node 26 is LTS, 24 in maintenance](https://raw.githubusercontent.com/nodejs/Release/main/schedule.json) |
| In-page script | [esbuild](https://esbuild.github.io/api/) builds one immediately invoked bundle into a generated string module | Works on Workers without file reads; avoid function stringification; alternative rolldown |
| Lint and format | [Biome](https://registry.npmjs.org/@biomejs/biome), enabling its [opt-in promise rules](https://biomejs.dev/linter/domains/) | [typescript-eslint excludes TypeScript 7](https://registry.npmjs.org/typescript-eslint/latest); fallback [oxlint type-aware](https://oxc.rs/docs/guide/usage/linter/type-aware.html) |
| Unit and Node tests | `node:test`, run under Node and Bun | [Bun's support is partial](https://bun.com/docs/runtime/nodejs-compat), so avoid snapshots and module mocks |
| Browser tests | [playwright-core](https://registry.npmjs.org/playwright-core) as a development dependency, injecting the built string | Tests the exact shipped script |
| Workers tests | [@cloudflare/vitest-plugin](https://developers.cloudflare.com/workers/testing/vitest-integration/migration-guides/migrate-to-vitest-plugin/) | The older pool package [is deprecated](https://registry.npmjs.org/@cloudflare/vitest-pool-workers/latest) |
| CLI arguments | [`util.parseArgs`](https://nodejs.org/docs/latest-v24.x/api/util.html#utilparseargsconfig) | Zero dependency; alternative commander |
| Hygiene | [knip](https://knip.dev/), [jscpd](https://github.com/kucherenko/jscpd), an allow-list script over [`pnpm licenses`](https://pnpm.io/cli/licenses) that fails on unknown | A licence check cannot detect copied code |
| Release | [npm trusted publishing](https://docs.npmjs.com/trusted-publishers) with [staged publishing](https://docs.npmjs.com/staged-publishing) and Changesets; defer JSR | A person approves each release with two-factor authentication |

**Publish one package with subpath exports (`.`, `./browser`, `./node`, `./workers`) and a CLI binary.** One version and one release setup beat four scoped packages for a library at this stage. The extension and reader can join later as private workspace members. Enforce the core's independence from DOM and Node with per-entry compiler settings, since packaging will not. The unscoped name was deliberately not checked on any registry; if it is unavailable, publish the same single package under the `@packmein` scope the owner is reserving.

Dependency advice also differed across the notes, between zero runtime dependencies and a set of parsers. Recommend this rule: **phases 1 to 3 carry no runtime dependency except the CSS tokenizer.** **Phase 4 adds parse5, and reader, archive and sanitising libraries stay optional.** Because plain `tsc` output would otherwise install all of css-tree, the build plan must choose between that dependency, bundling its tokenizer, or vendoring it with its notice. CDP type definitions from [`devtools-protocol`](https://registry.npmjs.org/devtools-protocol/latest) (BSD-3-Clause) stay development-only.

## Proof means zero requests, no active content and no lost text

Screenshot comparison alone misleads. An NSDI 2026 study of archive replay reported screenshots flagging [69% of pages against 15% for its layout-and-script method, which cut false positives from around 70% to under 10%](https://www.usenix.org/system/files/nsdi26-zhu-jingyuan.pdf), and no similarity threshold fixed screenshots without losing real errors. Packmein has an easier job because its output is static: the reference can be the same page session at the capture instant, not a second load. Capture a reference immediately before and after the engine runs, mask whatever differs between them, label noisy pages "unstable", and check that capture did not change the live page.

Open each saved file from `file://` in a fresh profile inside a [container with no network](https://docs.docker.com/engine/network/drivers/none/), record every attempted request, and scroll, hover, resize and switch to print and dark mode so conditional CSS fires. Playwright's [offline mode and routing leave gaps](https://playwright.dev/docs/api/class-browsercontext#browser-context-route-from-har), and whether its events show preconnect or DNS prefetch is unverified, so add a static scan of the output and a sinkhole-DNS variant.

Every threshold below is an unvalidated proposal to calibrate against measured noise and a few hundred human-labelled page pairs.

| Measure | Fixtures | Real-page corpus |
|---|---|---|
| Capture succeeds and opens within 60 s | All | At least 99% |
| Attempted network requests offline | 0 | 0 |
| Scripts, handlers, script URLs, password values, planted secrets | 0 | 0 |
| Visible-text recall; precision; order | 1.000 each | At least 0.995; 0.99; 0.98 |
| Area-weighted missing visual resources | 0 | At most 0.01, none over 5% of the first viewport |
| Visible leaf boxes within 2 px, by area | All, within 1 px | At least 0.97 |
| Accessibility tree score; order | Equal | At least 0.98; 0.97 |
| Pixel difference (global; share of bad 128 px tiles) | Near 0; 0 | At most 0.01; 0.02, else human review |
| Declared state assertions (forms, dialogs, shadow, canvas) | All | Not applicable |
| Two captures of a frozen page | Identical bytes apart from timestamp | Report |

Text, safety and isolation are hard gates. Weighting missing resources by area is a proposal; the [Memento Damage work](https://core.ac.uk/display/103431185) reportedly supports weighting by importance (secondary, paper not read). Use [pixelmatch](https://github.com/mapbox/pixelmatch) (ISC) or [odiff](https://github.com/dmtrKovalenko/odiff) (MIT); [DSSIM is AGPL or commercial](https://github.com/kornelski/dssim) and stays out. † Webrecorder's checker compares viewport pixels, text distance and resource status, and zeroes the scores when nothing loaded at all ([crawler](https://github.com/webrecorder/browsertrix-crawler/tree/819c7c560f505c6775767844e3e4aa83bed298c9)), a guard worth copying as an idea; its [three public QA metrics are documented](https://crawler.docs.browsertrix.com/user-guide/qa/).

Test the harness itself by deleting a stylesheet, image, font, paragraph or form value and adding a remote URL: each mutation must fail a gate.

The corpus needs tiers. Committed MIT fixtures cover one hard case each, served from two origins so cross-origin behaviour is real. A selected set of [web-platform-tests reference pages](https://web-platform-tests.org/writing-tests/reftests.html) ([BSD-3-Clause](https://github.com/web-platform-tests/wpt/blob/master/LICENSE.md)) serves as input pages. Openly licensed real pages carry per-asset attribution. A private frozen set of about 100 logged-out pages, stratified by type with some held out, publishes only a manifest, hashes and scores. With no failures, 100 independent pages would bound the failure rate near 3% by the rule of three. Whether private retention of recorded pages is lawful needs advice.

Pin the browser image, fonts, viewport, locale, clock ([Playwright can fix it](https://playwright.dev/docs/clock)) and recorded traffic.

Pull requests run fixtures and fast checks; nightly jobs run the corpus under Node and Bun with size, time and memory; a weekly live-web run detects drift without blocking. Fail a pull request when median size grows over 5%, or when paired timing over at least ten runs worsens by 20%, since [shared runners vary enough to make tight gates noisy](https://codspeed.io/blog/benchmarks-in-ci-without-noise) (a vendor measurement).

SingleFile is a reference column, never the oracle: run its [unmodified CLI](https://github.com/gildas-lormeau/single-file-cli) as a separate process in an optional job, which the [FSF describes as normally separate programs](https://www.gnu.org/licenses/gpl-faq.en.html). Keep it out of dependencies, and commit only scores, not its output files.

| Phase | Proposed exit gate |
|---|---|
| 1 In-page core | All fixtures pass isolation, safety and text gates in Chromium; Firefox and WebKit results recorded; harness mutations caught |
| 2 Node, Bun, CLI | Same fixtures under Node 24, 26 and Bun, including nested cross-origin frames; first corpus pass rate at least 60% |
| 3 Workers | Fixtures pass through Browser Run; a 50 MB page completes within memory; measured cost per capture |
| 4 Static | Isolation and safety gates pass; SSRF suite passes; losses against browser capture reported |
| 5 Extension | Logged-in, closed-root and permission flows pass on each shipped browser and device |
| 6 Reader and v1 | Isolation attack tests, offline and eviction recovery on phones, deletion and takedown paths; corpus pass rate at least 90% |

## Saved pages are hostile input, and shared copies carry legal weight

### Capture and display each need their own defence

A captured page attacks in two directions: it can steer a capturing server toward internal targets, and its saved HTML can attack whoever opens it. For server fetching, allow only HTTP and HTTPS, follow redirects manually, revalidate every hop, block private, loopback, link-local, metadata, multicast and mapped address ranges, and [connect only to the addresses that were validated](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) to defeat DNS rebinding. Whether Bun's fetch permits pinning was not verified. Self-hosted Chrome needs the same policy enforced at the network layer with its sandbox left on.

Cloudflare gives weaker assurances than a design can assume. This research found no documented way to resolve and then pin an address on Workers (unverified); a [compatibility flag routes global fetch as public traffic](https://developers.cloudflare.com/workers/configuration/compatibility-flags/); [VPC bindings reopen private reach](https://developers.cloudflare.com/workers-vpc/configuration/vpc-networks/) and should never be bound to a capture Worker. Browser Run [guardrails are an optional hostname allow-list](https://developers.cloudflare.com/browser-run/features/guardrails/) that says nothing about private addresses. This research found no documented protection against rebinding (an absence, not verified), so test it and ask Cloudflare.

Limit resources while streaming: bytes per resource and total after decompression, resource count, redirects, nodes, frame and import depth, image pixels and wall-clock time. Browser Run has [no fixed maximum lifetime for an active session](https://developers.cloudflare.com/browser-run/limits/), so packmein imposes one. Strip secrets from output, including tokens in retained URLs and in the recorded source address, and never read cookies or storage into a file. A logged-in capture still contains personal data in visible text and attributes, so treat it as private.

Hosted display needs headers, because [CSP `sandbox` does not work from a meta tag](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/sandbox). Serve captures from a [separate site with a sandbox policy, `nosniff` and related headers](https://web.dev/articles/securely-hosting-user-data), inside an iframe that never combines [`allow-scripts` with `allow-same-origin`](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe). A 2025 study found [script execution still possible on every functionality-preserving web archive it tested](https://www.securitee.org/files/kirchner_power_ccs2025.pdf), which argues strongly against any script in v1 output. How that isolation works offline on phones is an open experiment.

### Legal risk rises with hosting and sharing (not legal advice)

A user saving a page to their own device carries the least risk, a server holding private per-user copies carries more, and sharing or serving copies across users carries most. US fair use [turns on four factors](https://www.law.cornell.edu/uscode/text/17/107), and the Second Circuit held [Internet Archive's whole-book lending unfair](https://www.govinfo.gov/content/pkg/USCOURTS-ca2-23-01260/pdf/USCOURTS-ca2-23-01260-0.pdf) (search summary). No ruling on personal single-page saving was found. In the EU, private copying [does not cover unlawful sources](https://merlin.obs.coe.int/article/6908) (search summary). A US host seeking safe harbour needs a [registered agent, notice and takedown and a repeat-infringer policy](https://www.copyright.gov/512/), and whether that covers a service that itself fetches pages is for counsel.

[Circumventing access controls is separately unlawful](https://www.law.cornell.edu/uscode/text/17/1201), so packmein should ship no paywall bypass, crawler impersonation, CAPTCHA solving or proxy rotation. A 2026 appellate opinion [noted robots signals and paywalls as ways publishers control permission](https://www.ca5.uscourts.gov/opinions/pub/25/25-60550-CV0.pdf), while [robots rules are not access authorisation](https://www.rfc-editor.org/rfc/rfc9309.html). Honour them for automated or bulk capture, send an honest user agent and rate-limit.

Embedding fonts in a file that gets shared can amount to distributing them. The OFL (SIL Open Font License) FAQ [treats web fonts as distribution and subsetting them as modification, but lets documents embed fonts, whole or subset, without those limits](https://openfontlicense.org/ofl-faq/); which case a saved HTML file falls under is unsettled. Also, [Adobe's web fonts may not be self-hosted](https://helpx.adobe.com/fonts/web/font-licensing/webfont-licensing.html) (search summary). Offer omit, local-fallback and embed policies, keep licence metadata, and default to the conservative choice for shared captures. GDPR, EU platform duties and scraping case law were not researched.

## Risks cluster around unverified platforms and fidelity drift

| Risk | Consequence | Mitigation |
|---|---|---|
| Browser Run blocks or alters needed CDP methods | Phase 3 design changes | Experiment before the Workers step |
| Response bodies evicted or unavailable | Missing assets | Fallback ladder, measured corpus, reported provenance |
| 128 MB isolate or 32 MiB message limit | Large pages fail | Chunking, streaming, R2 spooling, hard caps |
| Rendered state cannot be expressed in markup | Visible differences | Per-feature fixtures; list limits to users |
| Lower fidelity than SingleFile for a long period | Weak adoption | Publish scorecard; compete on licence, embedding and reporting |
| Own CDP client grows into a browser library | Schedule slip | Narrow interface, adapter for existing sessions |
| Contamination from copyleft reading | Licence claim undermined | Role separation, provenance log, review |
| Serialisation mutation or SSRF defect | Security incident | Fail-closed verification, hostile fixtures, network-level egress policy |
| Fast platform and tool churn (many versions under a week old) | Rework | Pin versions; recheck at build start |
| Metrics noisy or gamed by corpus fit | False confidence | Noise masks, held-out pages, harness mutation tests |
| Store rejection or hosting takedowns | Phases 5 and 6 blocked | Narrow permissions, no bypass features, private by default |

Several gaps limit confidence further. No source measures how much any settle tactic improves fidelity. Firefox and Safari extension behaviour, iOS memory limits for large files, mobile browsers and Edge were barely examined. Community reports of [Playwright hanging over CDP under Bun](https://github.com/Rwanbt/unifia/issues/279) are secondary and unconfirmed. No dependency tree has had a full licence audit.

## The research's decision list is superseded by the plan

| Decision | Recommendation |
|---|---|
| Package shape and name | One package with subpaths; unscoped name if free, otherwise under `@packmein` |
| Runtime dependencies | CSS tokenizer only until phase 4, then parse5; choose dependency, bundle or vendor for the tokenizer |
| Record the permission to read copyleft source | New decision record, updated agent rules, role separation, legal check |
| Allowed licences | MIT, ISC, BSD, Apache-2.0, 0BSD, CC0 and BlueOak; confirm Unlicense; MPL only as a named exception |
| Copy permissive code or reimplement | Reimplement by default; vendor small isolated pieces with notices |
| Typed form text | Off by default |
| Presets and pruning | One faithful preset in v1; add smaller presets after the harness works |
| Scripts in output | None, including repair, scroll or deduplication scripts |
| Fonts and media | Embed used faces for personal captures, conservative when shared; media bytes opt-in |
| Browser scope | Chromium for driven capture; in-page core tested on Chromium, Firefox and WebKit |
| WARC and WACZ | Defer; keep the resource ledger rich enough to add them |
| Robots and identification | Honest user agent; honour robots for automated and bulk capture |
| Spending and accounts | Approve paid-plan spikes against Browser Run and set a ceiling |
| Corpus storage | Private recordings, public manifest and scores, after legal advice |
| Reader sharing model | Private by default; share the source link, not the copy; no cross-user serving |
| Release tooling | Trusted and staged publishing with Changesets; the owner performs the first publish |

## The research proposed these experiments, and the plan reorders them

The first five rows should finish before approval, or the plan should state them as conditions; the rest run during the build. Several spend money or touch accounts and need explicit approval.

| When | Experiment | Question it answers |
|---|---|---|
| Before | Browser Run raw CDP | Do context creation, recursive auto-attach, isolated worlds, interception, network load, chunked reads and snapshots work? |
| Before | Message size at 20, 30 and 40 MiB, binding and external | Where is the cap and what chunk size is safe? |
| Before | Offline output on three engines from `file:` | Do the CSP, `data:` fonts, `srcdoc` frames and declarative shadow roots behave? |
| Before | Page-model round trip on hostile and invalid trees | Can the walker and serialiser meet the fail-closed invariant? |
| Before | Response-body corpus | What share of assets does each method retrieve across caches, redirects, workers, frames and ranges? |
| Phase 1 | State fixtures | Do `:state()`, `:defined`, dialog emulation, canvas, WebGL and style comparison work as designed? |
| Phase 2 | Settle benchmark | Network idle, own counter, scroll step sizes and tall viewport: completeness against time |
| Phase 2 | Nested out-of-process frames, three levels | Lost requests or deadlocks? |
| Phase 2 | Node and Bun transport and launch | Large messages, headers, port against pipe, cleanup on macOS, Linux and Windows |
| Phase 2 | JavaScript disabled; cookie import | Does the walker run, and do cookie attributes survive? |
| Phase 3 | 10, 50 and 200 MB pages in a Worker | Peak memory, CPU and browser seconds |
| Phase 3 | Egress probes | Can fetch or Browser Run reach private addresses or be rebound? |
| Phase 4 | parse5 and CSS scanning inside workerd | Memory, charset handling and speed |
| Phase 5 | Extension transport and saving on devices | Messaging limits, Safari saving, closed roots, `chrome.debugger` |
| Phase 6 | Offline isolation and storage on phones | Separate-origin display, eviction and large-file rendering |
| Ongoing | Human labelling of page pairs | What thresholds should the gates use? |

## A later review found four gaps in this report

- Node and Bun have no built-in HTML parser, so verifying output there needs a dependency or a browser.
- In a local Chrome 158 check, a request from a sandboxed frame did not appear in the parent page's network events, and preconnects produced no request events.
- Server capture through Chrome needs a network policy for every request, not only checks on redirects.
- Text recall alone passes a page that wrongly shows hidden content.

The plan addresses each one. These checks were small and local; no capture engine was run.

## Conclusion

The research changes where the difficulty lies. Single-file packing has ample permissive precedent, and Workers can speak CDP directly, so the portability question that looks hardest resolves into one architectural rule: acquisition varies, the page model does not. What remains hard is knowing what was lost. A report of every missing asset, unreadable root and cut-off wait, plus a harness that can catch the engine's own silent failures, matters more to a late MIT entrant than matching SingleFile's file sizes. Both should exist from the first phase because pruning, static capture and the reader app all depend on them.

The build plan should therefore open with the pre-approval experiments and the owner's decisions on source reading, dependencies and secret handling, since each is cheap to settle now and expensive to reverse after code exists. It should treat every default, budget and threshold here as a hypothesis awaiting its first real-browser measurement.

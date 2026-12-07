# Ready

Todos that can be claimed once everything in their `Depends on` is in `done/`. Copy [../TEMPLATE.md](../TEMPLATE.md) to add one.

| Todo | What it delivers |
|---|---|
| [H1](H1-real-page-runner.md) | On hold: the real-page runner |
| [H2](H2-scheduled-real-page-runs.md) | On hold: nightly and weekly real-page runs |
| [R3](R3-shard-the-code-job.md) | Approved (D148 to D150): split the `code` job into a static job, three Node test shards and a Bun job, with `gate` unchanged; measure first |
| [E13](E13-page-crash-on-linux.md) | Research: why `Page.crash` on a frame's session shows no crash on Linux, and what the tree can rely on (D90) |
| [B9k](B9k-iframe-presentation-attributes-are-policy.md) | Presentation attributes on an `iframe` are policy drops; a pack-level test that the file is `complete` (D95, D96) |
| [B10d](B10d-chunked-transfer-from-the-page.md) | The page keeps the output and hands it out one chunk per evaluate (D55) |
| [B10e](B10e-step-timeout-closes-the-browser.md) | Every Chrome test step runs under a limit, and a step that times out closes its browser (D104, D105) |
| [B10g](B10g-sinkhole-unreadable-request-and-bad-settlems.md) | The sinkhole lists an unreadable request at once, `refusedConnections` races its wait against a lost page, and `settleMs` is range-checked (D139 to D141) |
| [B11c](B11c-verifier-checks-css.md) | Verifier accepts CSS that passes an allowlist check |
| [B11b](B11b-serializer-writes-stylesheets.md) | Serializer writes `style` elements |
| [B11e](B11e-inline-style-attributes.md) | Inline `style` attributes |
| [B11d](B11d-walker-reads-stylesheets.md) | Walker reads stylesheets |
| [B11f](B11f-keep-fragment-url-references.md) | Keep a CSS `url(#id)` that loads nothing |
| [B12b](B12b-page-fetch-and-images.md) | Fetch in the page; embed images |
| [B12c](B12c-srcset-and-picture.md) | `srcset` and `picture` |
| [B12d](B12d-fonts.md) | Fonts: embed, local, omit; hoist out of shadow trees |
| [B12e](B12e-media-option.md) | Video and audio by the `media` option; a video's current frame as its poster |
| [B12f](B12f-list-refused-and-empty-resources.md) | Refused and empty resources appear in `Report.resources` with computed bytes and hash; a header hash must be 64 lowercase hex or `INVALID_INPUT` (D106, D109) |
| [B12g](B12g-avif-and-heic-brand-sniffing.md) | AVIF and HEIC told apart from MP4 by their compatible brands, with a longer head (D108) |
| [B13a](B13a-closed-root-fallback-and-attack-pages.md) | A host `closedShadowRoot` that answers `null` falls back to the tracker, suspect getters make `shadowRoots` `open-only`, shadow-tree attack pages, and a documented `tracked` gap (D151, D153, D154, D156) |
| [B14a](B14a-captured-frames-lose-nothing.md) | A captured frame loses nothing, a `captureFrame` request carries the frame's parent and index, and a same-origin frame over a record limit is unreadable with a loss (D160 to D162) |
| [B15a](B15a-secret-fields-in-markup.md) | Remove secrets from form markup |
| [B15b](B15b-write-form-state.md) | Serializer writes form and dialog state |
| [B15c](B15c-walk-form-state.md) | Walker reads form and dialog state |
| [B16](B16-canvas-to-image.md) | Canvas as a background image; an unreadable WebGL canvas is `partial`; `state-dropped` back to informational |
| [B17](B17-source-address-cleaning.md) | Remove credentials and token parameters from addresses |
| [B18](B18-svg-and-mathml.md) | SVG and MathML by stages (D65); the umbrella, the first stage is B18a |
| [B18a](B18a-sanitise-svg-images.md) | Sanitise SVG files so an `img` and a CSS image can embed them |
| [C3a](C3a-scripts-off-empty-shell-note.md) | Chrome step: report a scripts-off page that shows an empty shell (D111) |
| [C5b](C5b-cdp-frames.md) | Child frames, cross-origin frames; claim after B14a is done |
| [C5c](C5c-cdp-closed-shadow-roots.md) | On hold: closed shadow roots resolved with the protocol |
| [C6b](C6b-cdp-byte-fallbacks.md) | Chrome step: content and network fallbacks, possible differences flagged |
| [C7a](C7a-cookies-isolated-and-off.md) | Chrome step: cookies `isolated` and `off` |
| [C7b](C7b-cookie-file-and-profile.md) | Chrome step: cookie file and dedicated profile |
| [C8b](C8b-egress-proxy.md) | Chrome step: egress address table and checked resolver |
| [C8d](C8d-egress-proxy-and-launcher.md) | Chrome step: egress proxy and launcher wiring |
| [C8c](C8c-egress-tests.md) | Chrome step: egress tests through the route |
| [C9a](C9a-node-spool-and-sinks.md) | Chrome step: file spool and output sinks |
| [C9b](C9b-node-capture.md) | Chrome step: `capture(url, options)` |
| [C10](C10-chrome-verification-of-large-output.md) | Chrome step: large output verified in Chrome in pieces |
| [C11a](C11a-cli-arguments-and-exit-codes.md) | Chrome step: `@packmein/cli` arguments and exit codes |
| [C11b](C11b-cli-binary-and-output.md) | Chrome step: the `packmein` binary |
| [C12](C12-fixtures-on-node-and-bun.md) | Chrome step gate: fixtures on Node 24, Node 26 and Bun |
| [C13](C13-stated-page-sizes.md) | Chrome step gate: stated page sizes verified in Chrome |
| [C14](C14-chrome-step-gate.md) | Chrome step gate: dated evidence, real pages (needs the owner's yes) |
| [C2d](C2d-endpoint-requires-browser-path.md) | Chrome step: a supplied endpoint must use a `/devtools/browser/` path (D99) |
| [C2c](C2c-node-launcher-follow-ups.md) | Launcher follow-ups: write backpressure and a piece cap, the next Chrome candidate, a deliberate close (D92). Sequenced after C14; ready to claim |

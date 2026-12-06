# The walker should read each sheet's CSSOM rules and resolve every `url()` against the sheet's own address

> Recommended by the agent, awaiting the owner. The plan's section 9.1 records the result.

**As of December 2026.** Experiment E11 asked which source gives the most faithful CSS text for a page, as the in-page walker will see it, and what a route must add to that source. Code is in `spikes/css-source/` on branch [`spike/e11-css-source`](https://github.com/permpress/packmein/tree/spike/e11-css-source/spikes/css-source) (commit `2a6863a`), which is never merged. Raw results were written to its git-ignored `out/` folder and are not committed.

## The verdict is "pass": CSSOM text with resolved addresses scored best among the sources a page can read synchronously

The pass condition was stated before the runs: one source, the `url()` resolution rule and a cost figure, each claim tied to a corpus page. Each source was scored by pixels, as a flat HTML file (the sheets of every tree replaced by one `style` element, resources left as written) against the live page in the same engine. A score of 0 means no differing pixel; 50 pages were tried per engine.

| Source | Pages with 0 differing pixels (Chrome / Firefox / WebKit) | What it gets wrong |
|---|---|---|
| `S`: served text, read as is | 32 / 33 / 33 | Relative `url()`; rules added or edited through the CSSOM; adopted sheets |
| `SB`: served text, `url()` resolved against the sheet | 41 / 43 / 43 | The same CSSOM edits and adopted sheets |
| `R`: CSSOM `cssText`, read as is | 36 / 36 / 36 | Relative `url()` (every engine keeps the address as written) |
| `RB`: CSSOM `cssText`, `url()` resolved against the sheet | **45 / 45 / 45** | Five pages in each engine, all cross-origin (see below) |
| `H`: `SB` while it matches the live rules, else `RB`, else unchecked `SB` | 47 / 49 / 49 | Three pages in Chrome and one in Firefox and WebKit; two of the Firefox and WebKit passes are false (see below) |
| `C`: computed styles written on each element | 44 / 47 / 47 | Pseudo-elements and `content` text (`selectors-strings`, `unicode`) and cross-origin frames in all engines; `url-forms`, `frame-srcdoc` and `frame-src-linked` in Chrome only; 5.0 MB for 50 pages in Chrome against 23.8 KB for `RB` (about 210 times) |

Recommendation (opinion, awaiting the owner): read `RB` in the walker's synchronous copy, as [B11d](../../todos/ready/B11d-walker-reads-stylesheets.md) already proposes, and add the rules in the section on what the route adds. `H` wins two more pages in Chrome, both cross-origin sheets whose server sends `Access-Control-Allow-Origin` but whose `link` has no `crossorigin` attribute (`xo-acao-no-attribute`, `xo-cors-import`). Those two wins come from the last fallback, a refetch of a sheet whose rules throw, and they hold in every engine. The refetch text cannot be checked against live rules. `H` also fetches every linked sheet to run its match check, which costs 2 to 6 times the `cssText` read before any fetch. Our reading is not to build `H`. A refetch of only the sheets whose rules throw could run in the later asynchronous phase, beside image bytes, and is an open question for the owner.

Firefox and WebKit refetch results for sheets without the header are void, because the counts hold false passes: `xo-import-from-local` for `S`, and it and `xo-no-cors` for `SB` and `H`. Playwright's request interception let `fetch` read a cross-origin sheet without the header (a hand-run probe in both engines showed a response with no `Access-Control-Allow-Origin`; its output was not kept). Without those, `S`, `SB` and `H` would score 32, 41 and 47 in every engine. Only Chrome's rows are valid for those pages. The `R`, `RB` and `C` rows do not depend on `fetch`.

## The setup used the repository's Chrome driver, a sinkhole and two cached engines

Versions: macOS 27.0.1, Node 24.19.0, Google Chrome 158.0.8127.108 headless through `packages/harness/src/chrome.ts`, and Playwright 1.65.1's cached Firefox 159.0 and WebKit 27.2. Nothing was downloaded. Every engine ran behind the harness sinkhole, and every address (including `http://b.test`, the second origin) was answered from memory by request interception. Other sessions loaded the machine (the load average ranged from 5 to 200 during the runs), so timings are noisy.

```sh
cd spikes/css-source
node run.mjs chrome && node run.mjs firefox && node run.mjs webkit
node perf.mjs chrome   # also firefox, webkit
node analyse.mjs
```

The 50 pages cover inline and linked sheets and `@import` chains with `media`, `layer()` and `supports()`. They hold modern rules (`@layer`, `@supports`, `@container`, nesting, `:is()`, `:where()`, `:has()`, `@scope`), vendor prefixes and rules the engine drops. They hold `url()` in eight forms, `image-set()`, custom properties with `url()` and `<base href>`. Sheets vary: adopted (document and shadow root), edited by `insertRule`, `deleteRule` or the CSSOM, in shadow roots, in three kinds of frame, with `media`, disabled, alternate, and in six cross-origin arrangements. Image files differ by path, so an address read against the wrong base paints another colour or nothing. Re-screenshotting each live page differed by 0 pixels in every run.

An in-page reader, written with saved getters for the sheet reads and indexed loops (no `for...of`; the spike's own bookkeeping is looser), reads every sheet of each root in both ways at once. Served text is `textContent` for a `style` element and an in-page `fetch` for a linked or imported sheet. Chrome's own reading came from `CSS.getStyleSheetText`, as in the harness.

## The `url()` rule: resolve against the sheet's address, because `cssText` keeps addresses as written

Every engine returns a relative `url()` unchanged from `cssText`, so `R` fails every page where the sheet's address differs from the document's (`linked-rel-url`, `xo-cors`, `base-href`, `url-forms`, `image-set`, `custom-prop-url`, `import-rel-url`, `shadow-link`, `frame-src-linked`). The rule that scores 0 on all of them in all three engines is:

- A linked or imported sheet resolves against its `href`. `import-rel-url` shows an imported sheet resolving against its own address, not the importer's.
- A `style` element and an adopted sheet resolve against the document's `baseURI`, so a `<base href>` counts for a `style` element (`base-href`). An adopted sheet passed with the same base (`adopted-document`), but that page has no `<base>`.
- A custom property holding `url()` resolves against the sheet that defines and uses it (`custom-prop-url`); a property defined in one sheet and used in another was not tested.
- A `data:` address stays as written (`linked-data-url`).

The spike resolved addresses with a regular expression, which handles only `url()`. A string address inside `image-set()` was not tested, which is one reason the real rewriter must read tokens.

## The route must skip alternate sheets, take import media from the rule and wrap `layer()` and `supports()`

| Gap | Evidence | What the route does |
|---|---|---|
| Alternate sheets report `disabled: false` in Chrome and WebKit (Firefox reports `true`) but do not apply | `disabled-alternate`: in the first Chrome run all four text readers drew a box the page did not; after the reader skipped a `link` whose `rel` holds `alternate`, they did not (the first run's output was not kept) | Skip it and a `disabled` sheet; a default or user-chosen alternate does apply and was not tested |
| WebKit gives an imported sheet an empty `media` | `import-media`: the `print` import applied in WebKit; the import rule's own `media` was right | Read `media` from the import rule |
| `layerName` and `supportsText` come without wrapper syntax | `import-layer`, `import-supports`: `base`, `display:grid` in all three engines | Write `@layer base {}` and `@supports (display:grid) {}` around the sheet's text |
| An import whose `supports()` fails: Chrome drops the rule from `cssRules`, Firefox keeps it without a sheet, WebKit loads the sheet | `import-supports` | Nothing to write; in WebKit the `@supports` wrapper keeps it inert |
| A cross-origin sheet without a CORS-enabled `link` throws `SecurityError` on `cssRules` | `xo-no-cors`, `xo-acao-no-attribute`, `xo-import-from-local`, `xo-cors-import` (all engines) | The page route reports a loss; the Chrome step supplies the text |
| Chrome also throws on a CORS `link` whose request failed | `xo-attribute-no-acao` | Would report a false loss; B11d must tell the two apart (open) |
| Rules of a cross-origin frame cannot be reached | `frame-cross-origin`: `contentDocument` is `null` | Same as the first row |

An import's condition therefore survives: `media`, `layer()` and `supports()` each read correctly once the adjustments above are made (`layer(base)` and `supports(display:grid)` were tried; a bare `layer` and a complex `supports()` were not). Imports inline before the rest of the importer's rules, which the spike did and which scored 0 for `import-chain`, `import-media`, `import-layer` and `import-supports`.

The sixth source, computed styles (`C`), recovered the cross-origin pages `xo-no-cors`, `xo-import-from-local`, `xo-acao-no-attribute` and `xo-cors-import` in every engine. It cannot take a pseudo-element or text in `content` (`selectors-strings`, `unicode`), fails `url-forms` and same-origin frames in Chrome, and writes about 210 times the bytes of `RB`. It is no source for the walker.

## Every edge case in the todo has a result; served text misses CSSOM edits and adopted sheets

| Input | Result |
|---|---|
| Cross-origin sheet without CORS | Rules throw; served text cannot be fetched in Chrome (`TypeError`). No text source reads it (`C` does, as styles). `xo-cors` (with `crossorigin` and the header) reads in both |
| Cross-origin sheet with the header but no `crossorigin` attribute | Rules throw; a refetch reads the text in Chrome (`xo-acao-no-attribute`) |
| Rule dropped at parse | `dropped-at-parse`: `cssText` lacks a `color:` with no value, an unknown property and a rule with `:foo()`; served text keeps them. Pixels equal in all engines. A late `@import` has no effect in the engine, and pixels are equal (`import-late-ignored`) |
| `insertRule`, `deleteRule`, CSSOM edits, adopted sheets | Read only from the CSSOM. Served text fails `insert-rule-style`, `insert-rule-linked`, `delete-rule`, `cssom-mutation`, `adopted-document`, `adopted-shadow` in all engines |
| Relative `url()` in a linked sheet | Resolved by the rule above in `RB`; kept as written by `R` |
| `@import` with condition | Survives with the adjustments above |
| Vendor prefixes | The engine rewrites aliases in `cssText`: Chrome writes `box-shadow` for `-webkit-box-shadow` and `appearance` for `-webkit-appearance`; Firefox writes `user-select` for `-webkit-user-select`; WebKit keeps `-webkit-box-shadow`. Pixels equal in the same engine |

In `vendor-prefix` and `syntax-zoo`, `cssText` also rewrites values: `#e33` becomes `rgb(238, 51, 51)`, `color-mix(in srgb,red 40%,blue)` becomes `color-mix(in srgb, red 40%, blue 60%)`, `border:2px solid #000` becomes three longhands, and `@keyframes` `from`/`to` become `0%`/`100%`.

## The styles score reaches 1 only if the truth is parsed by the engine too

The harness's declaration reader (`declarationsOf` in `css.ts`) scored the strict comparison: `R` and `RB` matched 0 of 50 pages, because every `cssText` value is respelled. Passing both the debugger's text and the candidate's text through a constructed sheet in the same Chrome removes that. Then `RB` matched all declarations, with none extra, on 41 of 50 pages, against 42 for `S` and 43 for `H`. The spike's declaration count (unlike its file builder) did not skip disabled or alternate sheets, so the true counts are 42, 43 and 44; the reader was not rerun.

The nine misses of `RB` (eight, after that correction) have three causes. Five sheets cannot be read (`frame-cross-origin`, `xo-no-cors`, `xo-acao-no-attribute`, `xo-import-from-local`, `xo-cors-import`). Three have a debugger text that predates a CSSOM edit (`insert-rule-linked`, `delete-rule`, `cssom-mutation`), so the harness's own view is stale there. One is the counting artefact on `disabled-alternate`, which holds a disabled sheet and an alternate one. Firefox and WebKit have no such reader, so their runs scored pixels alone.

## Cost: about 30 ms for 28,000 rules, and up to 1.4 times the bytes

Median of 7 runs in the page (5 for the hybrid check, one run for the refetch), with saved getters and indexed loops. The `cssText` column joins the rule text and does not resolve `url()`; resolution cost was not measured.

| Sheet | Served read | `cssText` read | Hybrid check | Refetch |
|---|---|---|---|---|
| 1 MiB, 27,887 rules | 0 / 1 / 0 ms | 29 / 40 / 19 ms | 145 / 99 / 62 ms | 15 / 12 / 25 ms |
| 2,000 rules (134 KB) | 0 / 0 / 0 ms | 3 / 4 / 2 ms | 17 / 11 / 6 ms | 3 / 4 / 5 ms |
| One rule of 1 MiB | 0 / 1 / 0 ms | 4 / 1 / 5 ms | 24 / 6 / 10 ms | 45 / 11 / 15 ms |

Order of figures: Chrome / Firefox / WebKit. The `cssText` of the first sheet is 1,466,900 characters against 1,048,595 served. The page's JavaScript heap kept 1.47 MB for it in Chrome after a forced collection. Whole-file sizes over the 50 pages in Chrome are `S` 20,497, `SB` 20,893, `R` 23,428, `RB` 23,818 and `H` 21,485 bytes. A served read kept about 100 bytes, because the string is shared with the document; native memory was not measured. The growth was 1.40 times for 27,887 small rules, 1.32 for 2,000 rules and 1.00 for one large rule; time follows the rule count. The `textLength` check of 1 MiB applies to the text the walker reads, so a served sheet of about 750 KB made of small rules can fail it.

## What was not tested

- Real pages, and whether the corpus' coverage is typical.
- A constructed sheet's own base address (the walker reads the document's `baseURI`), a custom property defined in one sheet and used in another, a bare `layer`, a complex `supports()`, and an alternate sheet chosen by `default-style` or by the user.
- Opening a file that one engine serialized in another (aliased and respelled properties).
- Declarations in Firefox and WebKit (only Chrome has a debugger reader).
- The `style` attribute, string-form `image-set()`, `@import` cycles, many sheets per page, and sheets that change between the read and a refetch.
- Hostile pages that replace the saved getters (see the clean-getters result) and a `Proxy` on a sheet.
- Native memory, and Safari.
- Firefox and WebKit cross-origin refetch: the interception made the result invalid.
- The first Chrome run exposed two corpus mistakes (two cross-origin pages shared one file path, and a default background hid imported rules); both were fixed and every engine was rerun.

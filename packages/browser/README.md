# @packmein/browser

`@packmein/browser` holds the pieces of packmein that run in a web page: a walker that copies a live page into records, a verifier that checks saved bytes with the browser's own parser, and two scripts that a host injects into a page. As of December 2026 it is private and unpublished, and anything here may change.

## The walker copies the page in one synchronous step

`walk(document, installed, options)` reads the light tree and the shadow trees of a page and returns its records, its losses and how its getters were read. It never awaits and changes nothing. It reads only through DOM functions that `install` saved, calls them only through the saved `Reflect.apply`, and keeps its state in objects with no prototype, so a page that replaced a getter, an iterator or a built-in cannot change what is read or written. It records elements, text and attributes. It skips comments, processing instructions and a `template`'s content. It never records the `value` of an `input` or the text of a `textarea`. A link's `href` is the resolved address, unless it starts with `#`. `style` elements and attributes pass through for the serializer to drop. A tree over a limit (`limits.nodes`, `RECORD_LIMITS`) throws `INVALID_INPUT`. That includes a script (or any text node) over 1 MiB, which throws and is not cut.

Each open shadow root becomes a `shadow` operation, then the root's children, then its host's light children. A root takes an id and counts toward `limits.nodes`. A closed root is found through a lookup, from the early hook or from the `closedShadowRoot` function that the embedding program passes, and is serialized as an open declarative root with no loss. The walk adds the loss `shadow-root-dropped` for a root it found but could not read: a lookup that throws or answers with something that is not that element's root, or a late page whose `shadowRoot` getter answers falsely.

`install(mode, document)` saves the getters and says how far they can be trusted. The mode sets the report's `getters` field:

| Mode             | Where it runs                           | `getters`                          |
| ---------------- | --------------------------------------- | ---------------------------------- |
| `new-document`   | The page's own world, at document start | `early`                            |
| `isolated-world` | An isolated world, at document start    | `isolated`                         |
| `late`           | After the page's scripts                | `late-unflagged` or `late-flagged` |

A late install checks that each saved function looks native, then reads the page again through the getters of a fresh `about:blank` frame and compares. A function that is not native, or a tree that differs, adds the loss `getters-replaced` and makes the capture `late-flagged` and `partial`. Every late walk also adds the informational loss `getters-unverified`, because its getters could not be shown clean; a late walk that flags nothing stays `complete`. `late-unflagged` is no guarantee: a page that wraps the native getters in a Proxy, in its own realm and in each new frame, passes every check, and callers who need proof use the early hook. If the frame cannot be made or read, the report gets the flag `frame-unavailable`. The frame adds one node, two mutation records and one `load` event to the page.

```ts
import { snapshot } from '@packmein/browser'

const { bytes, report } = await snapshot(document, { limits: { nodes: 50_000 } })
console.log(report.status, report.getters)
```

`snapshot(document, options)` is the whole page route. It checks the signal and `unsupportedInPage(options)` before it reads anything, then walks, packs and verifies. A page cannot honor `javascript: false`, `cookies`, `scroll: true`, `viewport`, `timeouts`, `allowPrivateNetwork: true` or `formText: true`, so `snapshot` rejects with `UNSUPPORTED_OPTION` and names them. It calls `install('late')`, so its report is always late.

## Closed shadow roots need the early hook in the page's world, or a lookup from the embedding program

A page cannot read a closed shadow root, so the report says whether the walk could: `shadowRoots` is `tracked` when closed roots were looked up and `open-only` when only open ones could be read.

| How the walk ran                                                                           | `shadowRoots` | Closed roots                                                        |
| ------------------------------------------------------------------------------------------ | ------------- | ------------------------------------------------------------------- |
| `new-document` install, page's own world                                                   | `tracked`     | Read, if made after the install                                     |
| The host passes `closedShadowRoot` (`walk` options, or `snapshot`'s third argument)        | `tracked`     | Read as the hook answers; a `null` asks the tracker, if any         |
| `isolated-world` or `late` install, no hook                                                | `open-only`   | Not seen, and no loss can name them                                 |
| `new-document`, but the page replaced `attachShadow` after the install (also with a hook)  | `open-only`   | Roots made through the page's own replacement may be missing        |
| Any install that found a suspect getter (a getter that fails the native-code or name test) | `open-only`   | Even with a hook: the getters that vouch for an answer may be fakes |

When the host passes `closedShadowRoot` and a `new-document` install's tracker is also there, the host's hook answers first. The walk asks the early hook's tracker only for an element that the host's hook answered `null` or `undefined` for, and applies the same check to its answer, that the saved `ShadowRoot.host` getter names the element. A host answer that is not `null` wins. A host answer that is refused, or a host hook that throws, counts as unreadable and does not fall back. The late frame comparison alone (`differs-from-frame`) does not change `shadowRoots`, because the field must not move after the tree is read. The tracker cannot answer for elements inside frames, so a host's `null` for one of them means no root.

The install script's tracker changes one function in the page, `Element.prototype.attachShadow`. The function becomes a `Proxy` of the native one, with the same name, length and property flags. Its `toString` shows `[native code]` (V8 leaves out the name). Each call reaches the native function with its arguments, and the root it makes stays closed.

When the element's `shadowRoot` getter returns `null`, the tracker keeps the root in a `WeakMap` under that element. It adds no property to the page and changes no node. It reads through functions saved at install, so a page that later replaces `WeakMap`, `Reflect` or `shadowRoot` cannot change what it finds. An error that the native function throws carries one extra stack frame, so a page that inspects stack traces can tell the wrapper from the native function.

The frozen hook object does not carry the lookup, so a page that finds the hook's name cannot get live closed roots. It can still call `walk` and read their text.

`tracked` means that the lookup was there, not that it found every closed root. The tracker does not see:

- a root that the HTML parser makes from `<template shadowrootmode="closed">`, which never passes through `attachShadow`;
- a root made by `setHTMLUnsafe`, or by cloning a host with a clonable root;
- a root made through another realm's `attachShadow`, such as an `iframe`'s (see the next section);
- a root made before a late install;
- manual slot assignment (`slot.assign`), which the walk does not read.

## Frames: the walker reads what the page can read, and the host supplies the rest

The walker reads each `iframe` through the saved `contentDocument` getter, in the same synchronous step as the rest of the page. A frame is readable when its document is HTML, has an `html` root, is no longer `loading`, and is not the first `about:blank` of a frame whose `src` or `srcdoc` names a page. The walker reads it in document order, gives it the next frame id of the capture (the top frame is 0), and numbers its nodes from 1. The `iframe`'s operation carries `childFrame`. All frames share `limits.nodes`, and `limits.frameDepth` (default 8, at most 64) stops the descent.

| Frame                                                                                                                       | What the walker does                                | In the file                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Same origin, `srcdoc` that has loaded, `about:blank`, a sandbox with `allow-same-origin`                                    | Reads it                                            | Its text, in a sandboxed `srcdoc` frame, or empty with `frame-over-limit` and `frame-unreadable` when it breaks a record limit |
| Another origin, a sandbox without `allow-same-origin`, a `src` or `srcdoc` that has not loaded, a document that is not HTML | Sets `childFrame`, adds an entry to `frameRequests` | The records of the `captureFrame` hook, else an empty frame and `frame-unreadable`                                             |
| Deeper than `limits.frameDepth`                                                                                             | Reads nothing, sets no `childFrame`, asks no hook   | An empty frame and `frame-unreadable`                                                                                          |

A same-origin frame that breaks a record limit (text over `textLength`, an attribute over `attributeLength`, more than `attributesPerElement` attributes, or an element outside the HTML, SVG and MathML namespaces) does not fail the capture. The walker leaves out that frame and every frame inside it, gives back their nodes, so only kept frames count against `limits.nodes`, keeps their ids unused, and adds the loss `frame-over-limit`, which makes the file `partial`. A second count of every node read is never undone, so a page cannot make the walk do more than twice `limits.nodes` of work. The serializer then finds no records and also reports `frame-unreadable`. A record limit broken in the top frame, or the capture-wide `limits.nodes`, still fails the capture with `INVALID_INPUT`.

A frame that has not loaded still shows its first `about:blank`. The walker never reads that as an empty page: it asks the hook instead.

`snapshot(document, options, { captureFrame })` calls the hook for each entry of `frameRequests` after the copy, one frame at a time, with a frozen `{ frame, url, parent, index, firstFreeFrame }`. `parent` is the id of the frame that holds the `iframe`. `index` is that `iframe`'s place among its parent's `iframe` elements, from 0, in the order the walk visits nodes, so a host's shadow root comes before its light children. The walk never visits an `iframe` inside a closed shadow root it cannot read, so it does not count one. Both come from the walker's own counters, never from the page or from a hook's records. The hook answers with the records of that frame: a `frame` record for `frame`, then its `nodes`. A frame nested in its answer takes ids from `firstFreeFrame` on, and the next request starts after the highest id that the hook used. `snapshot` holds a hook's records until its iterator ends, so a hook that throws leaves nothing of its frame behind. A hook may define only the frame it was asked for and frames from `firstFreeFrame` on. It may write only into frames it defined. A hook that breaks either rule, names a child below `firstFreeFrame`, or returns more than `RECORD_LIMITS.nodes` items fails the capture with `INVALID_INPUT`. An abort is passed on as `ABORTED`. Any other throw leaves the frame empty.

A host can also pass `iframe` elements to place: `walk(optionsJson, owners)`. The result's `ownerPlaces` holds one entry per element, in the same order: `{ parent, index }` as the walk met it, or `null` if the walk never visited it. The walk never visits an `iframe` in a closed shadow root it cannot read, or one inside a frame that `frame-over-limit` left out. An `iframe` below the depth limit is placed but never requested. These places use the same count as the frame requests. A host that has each Chrome frame's owner element can therefore match each request to a Chrome frame without comparing addresses. `@packmein/cdp` does this.

A frame that the walker reads through its parent has its own `attachShadow`, which the tracker never wrapped. The walk therefore reports `shadowRoots: 'open-only'` once it reads any frame, unless the host passed a `closedShadowRoot` lookup, which covers every element. The `captureFrame` hook's own records are the host's to report.

The parent's saved getters read the child's nodes, so a child's scripts cannot swap the functions it reads with. Only E10's one cross-realm trick was tried against this. A late walk's getters may already be replaced, in frames as on the top page. When the serializer writes a frame's document, it drops the frame's `src` without a loss, because `srcdoc` replaces it. A frame that was not captured keeps `reference-dropped` for its `src`.

## Images: the walker names them, and the page's own `fetch` supplies the bytes

The walker turns the `src` of each `img`, and of each `input` of type image, into `{ resource: handle }`. The handle is the address as the report shows it (without credentials, and a `data:` address cut to its head), numbered when two addresses show alike. An image used three times is one request and three attributes. The address is the `currentSrc` of the image, and the request is `loaded` when the image has loaded (`complete` and a `naturalWidth` above 0). Without a `currentSrc` it is the resolved `src`, and the request is marked `loaded: false`: the image is reported as failed and never fetched, so the report says why it is missing. An `img` with a `srcset` or inside a `picture` is written the same way: its `src` is the image the browser chose (`currentSrc`), whether or not the element has a `src` attribute, and its `srcset` and `sizes` are left out. A chosen image that did not load is a failed request for the address the browser tried (its `currentSrc`), or for the first address of the `srcset` when the browser named none. The `source` elements of a `picture` stay in the records, without their `srcset` and `sizes`, and the serializer leaves them out. A reader on a larger screen sees the image that the capture's viewport chose. A `data:` or `blob:` address is a request like any other. `WalkResult.resourceRequests` lists every request. Raw addresses are not copied into the records.

`snapshot` asks the `fetchResource` hook for each loaded request after the walker's synchronous copy of the page, one at a time, and passes its items to the packer. The hook gives one `resource` item, then its chunks. Whatever handle it names, `snapshot` replaces it with the request's own. A hook that throws before its header leaves the resource `failed`. Any other hook error ends the capture with `INVALID_INPUT`, or with `ABORTED` if the signal fired. Without a hook, `snapshot` uses the page's own `fetch` through `createPageFetcher`:

- It calls `fetch(url, { credentials: 'same-origin', cache: 'force-cache', signal })`, so a login-gated image on the page's origin works, and the HTTP cache supplies bytes the page already drew. A cross-origin image gets no cookies.
- It reads the whole body, up to `limits.resourceBytes`, before it gives the header, so a failure halfway is a `failed` header. A `Content-Length` over the limit is `oversized` before any body is read, and a body that grows past the limit is cut and `oversized`.
- Every header says `via: 'fetch'`. The bytes can differ from what the page drew, for example when a CDN changed the file. The Chrome route's `Network` bytes are the better source, and nothing here detects a difference.
- `fetch`, the `Response` and `Headers` readers and the stream reader are saved with the getters. A late install that finds `fetch` replaced reports `getters-replaced`, which makes the capture `partial`, and still reads through the replacement, because a library that wraps `fetch` normally forwards to the native one.

A cross-origin image without CORS cannot be read by a page, so the file is `partial` with `resource-unreadable` (D66). A page whose Content Security Policy forbids `connect-src` for an address fails that address the same way. The report shows a `data:` address by its head only.

## Stylesheets: the walker reads the rules the page applies, and a later step makes handles

For each `style` and `link` element the walker reads the element's `sheet`, and for the document and each shadow root its adopted sheets, all through saved getters. A sheet becomes one `StylesheetRecord`: the `cssText` of its rules joined by newlines, the element's `owner` id (none for an adopted sheet), the `scope` (0 or a shadow root's id), the sheet's `media`, and a `base`. The text is the CSSOM's, so comments and rules the engine dropped at parse time are gone, values are re-spelled, and a rule added with `insertRule` is there (E11, D37). The harness compares declarations after passing both texts through a constructed sheet, which removes the re-spelling from the score.

- **Base.** A linked or imported sheet takes its own address. A `style` element and an adopted sheet take the document's `baseURI`, so a `<base href>` counts.
- **Skipped.** A sheet with `disabled` set, a `link` whose `rel` lists `alternate`, and a `link` that has no sheet (`preload`, a failed load) give no record. A sheet whose `media` never matches is kept with its `media`.
- **Imports.** An `@import` with a loaded sheet becomes a record of its own, placed before the importer's, owned by the same element. Its `media` is the import's. Its text is wrapped in the import's `supports()` and `layer()` conditions, and in the `@media` of every importer above it, so a print-only sheet's import stays print-only. An import that has no sheet loads nothing and is left out. The walker follows imports up to 16 levels deep and drops deeper ones with `style-dropped`.
- **Unreadable sheets.** A cross-origin sheet without CORS throws on `cssRules`. The record is left out and the report says `resource-unreadable` for its address, so the file is `partial`. Chrome throws the same error for a `link` whose own request failed; the synchronous copy cannot tell the two apart, so the report gives such a sheet `resource-unreadable` too. Nothing is refetched in the copy (D37).
- **Limits.** The text of one sheet may not pass `RECORD_LIMITS.textLength`: the walk throws `INVALID_INPUT` naming it, or, inside a frame, loses that frame. Each record counts as one node against `limits.nodes`. The text of all sheets together may not pass 16 times `textLength`, because a page can make one sheet be read many times. If wrapping a sheet in its imports' conditions takes it past `textLength`, only that sheet is dropped, with `style-dropped`.
- **Frame base.** A `frame` record carries `base` when the document's `baseURI` differs from its `url`, so that a relative `url()` in a `style` attribute resolves as the page resolves it.
- **Missing getters.** A page that lacks a sheet getter gets no stylesheets and one `style-dropped` loss. If a page replaces a sheet getter after install, the report names it as it names any other replaced getter, and the frame comparison compares the sheets too.

The walker puts the text in one string segment. `resolveStylesheets` (`stylesheet-items.ts`) runs after the copy, in `snapshot` and in the Chrome driver. It calls core's `rewriteCss` with the record's `base` and turns each `http`, `https` and `data` address into a handle named from the absolute address. It then adds a request for each handle beside the images, so the same `fetchResource` hook supplies the bytes. Any other reference, and every `@import`, is neutralized and reported (`reference-dropped`, or `style-dropped` for an at-rule). A sheet that grows past the text limit once escaped is written empty with `style-dropped`, and the pack goes on. A record with no `base` is left alone, and the serializer neutralizes its references. The fonts option is B12d's: every `@font-face` address is fetched for now.

## Two scripts let a host read the page before page code runs

`INSTALL_SCRIPT` and `INJECTED_SCRIPT` are strings built by `scripts/bundle.mjs` with esbuild and committed in `src/generated/injected.ts`. Run `pnpm --filter @packmein/browser bundle` after a source change; a test fails when the file is stale.

The host wraps `INSTALL_SCRIPT` in a function with two parameters, `PACKMEIN_MODE` and `PACKMEIN_HOOK` (a random name), and registers it with `Page.addScriptToEvaluateOnNewDocument`, with a `worldName` for an isolated world. The script saves the getters and defines one frozen object on `window[PACKMEIN_HOOK]`, which cannot be assigned, redefined or deleted. The object carries a `walk(document, options)` made at document start, so a page that replaces a built-in later cannot change the code that reads it.

`INJECTED_SCRIPT` is an expression, to be evaluated with a `PACKMEIN_HOOK` parameter in the same world. Its value has two methods, `walk(optionsJson)` and `run(optionsJson, hooks)`. `hooks` is an object of functions in the same page. `run` returns the report and the file as base64 chunks of at most 8 MiB of raw bytes. Without a hook it installs late. A host must wrap it as described, because a bare script would take its hook name from a page global. It brings the packer and the serializer into the page, and `Array`, `Map`, `Set` and `JSON` there are the page's own: a page that replaced them before it ran can change what `run` packs and verifies. Only `walk` on the hook, and `run` in an isolated world, are held against such a page. The Chrome route should take the records from the hook and pack them in the host.

## Only Chrome has been tested

The tests in `packages/harness` run the scripts in Chrome only. Saved files are also opened offline in Firefox and WebKit. These are untested: the scripts in those engines, a Content Security Policy that forbids injected scripts, extension worlds, and popups, and cross-origin frames that `captureFrame` does not answer. `dist/` declarations of `walk`, `snapshot` and the hook types name DOM types, so a package that compiles against them needs `lib: dom` or `skipLibCheck`.

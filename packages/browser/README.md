# @packmein/browser

`@packmein/browser` holds the pieces of packmein that run in a web page: a walker that copies a live page into records, a verifier that checks saved bytes with the browser's own parser, and two scripts that a host injects into a page. As of December 2026 it is private and unpublished, and anything here may change.

## The walker copies the page in one synchronous step

`walk(document, installed, options)` reads the light tree of a page and returns its records, its losses and how its getters were read. It never awaits and changes nothing. It reads only through DOM functions that `install` saved, calls them only through the saved `Reflect.apply`, and keeps its state in objects with no prototype, so a page that replaced a getter, an iterator or a built-in cannot change what is read or written. It records elements, text and attributes. It skips comments and processing instructions, a `template`'s content and closed shadow roots, and an open shadow root adds the loss `shadow-root-dropped`. It never records the `value` of an `input` or the text of a `textarea`. A link's `href` is the resolved address, unless it starts with `#`. `style` elements and attributes pass through for the serializer to drop. A tree over a limit (`limits.nodes`, `RECORD_LIMITS`) throws `INVALID_INPUT`. That includes a script (or any text node) over 1 MiB, which throws and is not cut.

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

## Two scripts let a host read the page before page code runs

`INSTALL_SCRIPT` and `INJECTED_SCRIPT` are strings built by `scripts/bundle.mjs` with esbuild and committed in `src/generated/injected.ts`. Run `pnpm --filter @packmein/browser bundle` after a source change; a test fails when the file is stale.

The host wraps `INSTALL_SCRIPT` in a function with two parameters, `PACKMEIN_MODE` and `PACKMEIN_HOOK` (a random name), and registers it with `Page.addScriptToEvaluateOnNewDocument`, with a `worldName` for an isolated world. The script saves the getters and defines one frozen object on `window[PACKMEIN_HOOK]`, which cannot be assigned, redefined or deleted. The object carries a `walk(document, options)` made at document start, so a page that replaces a built-in later cannot change the code that reads it.

`INJECTED_SCRIPT` is an expression, to be evaluated with a `PACKMEIN_HOOK` parameter in the same world. Its value has two methods: `walk(optionsJson)` and `run(optionsJson)`, which returns the report and the file as base64 chunks of at most 8 MiB of raw bytes. Without a hook it installs late. A host must wrap it as described, because a bare script would take its hook name from a page global. It brings the packer and the serializer into the page, and `Array`, `Map`, `Set` and `JSON` there are the page's own: a page that replaced them before it ran can change what `run` packs and verifies. Only `walk` on the hook, and `run` in an isolated world, are held against such a page. The Chrome route should take the records from the hook and pack them in the host.

## Only Chrome has been tested

The tests in `packages/harness` run the scripts in Chrome. Firefox and WebKit, Content Security Policy that forbids injected scripts, extension worlds and frames that the hook does not cover (`srcdoc`, `document.write`, popups) are untested. `dist/` declarations of `walk`, `snapshot` and the hook types name DOM types, so a package that compiles against them needs `lib: dom` or `skipLibCheck`.

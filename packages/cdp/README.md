# @packmein/cdp

`@packmein/cdp` speaks the Chrome DevTools Protocol over a connection that the caller supplies. As of December 2026 it is private and unpublished, and anything here may change. It starts no browser and opens no socket: pipes and WebSockets come in later packages that implement `CdpConnection`.

```ts
import { CdpClient, type CdpConnection } from '@packmein/cdp'

const client = new CdpClient(connection, { maxMessageChars: 31 * 1024 * 1024 })
const { frameTree } = await client.session(sessionId).send('Page.getFrameTree')
```

## What the client does

`CdpClient` numbers each command, matches replies to commands by id, and delivers events to the listeners added with `on`. `session(id)` returns a view that adds the session id to each command and passes on only that session's events. `closed` is an `AbortSignal` whose reason is the error that ended the client.

- A command waits at most `timeoutMs` (30 seconds by default). A timeout rejects that command with `CdpError('timeout')` and leaves the client open.
- An aborted `signal` rejects the command with the signal's reason. A command already written still runs in Chrome, which has no cancel; its late reply is counted in `unmatchedReplies` and dropped.
- Chrome's error reply rejects with `CdpError('command')`, which holds Chrome's code and message cut to 1,000 characters.
- Params that JSON cannot hold reject with `INVALID_INPUT` before anything is written.

## The other side is untrusted

A message that is not JSON, not an object, or not text closes the client with `CdpError('protocol')`, which quotes the first 200 characters. A message longer than `maxMessageChars` does the same without quoting it. The default is 96 MiB, below the 100 MiB message that hung Chrome's driver in research E8; Browser Run's socket needs 31 MiB. Closing rejects every waiting command with the same reason, once, and drops the listeners. A reply with an unknown, repeated or non-numeric id is counted, never fatal. A listener that throws does not stop the others; the error goes to `onListenerError`.

The client keeps one entry per waiting command, and each entry is removed on reply, timeout, abort or close. The client refuses an oversized message only after the connection has built it, so a connection must bound its own frames before it builds the string. `maxMessageChars` counts characters (UTF-16 code units), not bytes.

## Contexts and targets

`createContext(client)` makes a browser context that holds one capture (`Target.createBrowserContext` with `disposeOnDetach`), and `openPage(client, context)` opens an empty page in it on a flat session. `context.dispose()` closes the context, can be called twice, and resolves when Chrome has already left; any other failure rejects.

`TargetTree.start(client, page, { onTarget })` calls `Target.setAutoAttach` on the capture's own page session with `flatten` and `waitForDebuggerOnStart`, and on each frame and dedicated worker session below it. It never calls it on the browser session, which would pause the targets of every context. For each frame or worker, `onTarget(target)` runs first and Chrome lets the target run only after it returns. If it throws, the capture has failed: `tree.failed` aborts, `tree.settled()` rejects with that error, and the target stays paused until its context is disposed. A target that detaches during its setup is not an error.

- `tree.targets()` lists targets that have a session of their own: the page, each frame that Chrome moved into another process, and each dedicated worker (`kind` is `page`, `frame`, `worker`, `popup` or `other`).
- `tree.localFrames()` lists frames that share their parent's process. They have no target; the tree learns them from `Page.frameAttached` and `Page.frameNavigated` on the process's session, so the setup must enable `Page`.
- A command to a session that has detached or crashed rejects at once with `CdpError('detached')`. The tree enables `Inspector` on the page and on each frame, so that a crash (`Inspector.targetCrashed`) marks the target; a worker's session has no such domain.
- When the connection ends, every target is marked gone. The tree holds at most `maxTargets` targets and as many local frames (1,000 by default); a page that starts more fails the capture with `INVALID_INPUT`.

What the tests rely on: the harness's sealed Chrome (headless, a temporary profile, a proxy that refuses every address but the local fixture servers) with Chrome's own `IsolateSandboxedIframes` on for the sandboxed-frame test and off for the others. The product keeps the feature on and relies on sessions for sandboxed frames (D87, 2026-12-06); the tests that turn it off are an older setup that C8d removes when the harness starts Chrome through the launcher of `@packmein/node`. Chrome 158 attaches frames and dedicated workers through a page's auto-attach, but not popups or shared workers; service workers attach only from the browser session. The tree therefore lists the frames and workers of its page, and a popup stays outside it.

## Requests

`new RequestTable(client)` keeps one table of every request of one capture. Call `table.watch(session)` on the capture's page session before it loads anything, and on every frame and worker from the `onTarget` of `TargetTree`, so that Chrome has not yet let the target run: `watch` turns `Network` on with E3's buffer limits (1 GiB in all, 512 MiB for one body) and sets `Network.configureDurableMessages` to the same. Those are E3's numbers, not a measure of what holding them costs the host. The table listens to the client and reads only the sessions it watches, so two captures keep two tables.

A `RequestRecord` follows one request from `requestWillBeSent` to `loadingFinished` or `loadingFailed`: its `chain` (every address of a redirect, the first first), `url` (the last one), `status` and `mimeType` of the last response, `encodedBytes`, `decodedBytes` (the sum of `dataReceived.dataLength`), `fromCache`, `state`, `failure`, `initiator` and `frameId`. It holds no body. A 304 shows as `status: 304`.

- Request ids belong to one session. A record is keyed by the first `(session, requestId)` pair, and a later pair is linked to it when Chrome reports the same id for an address on its chain, or an id for which only one request is pending. Chrome 158 does this for a worker's script: the request starts on the page's session and ends on the worker's.
- `byUrl(url, frameId?)` finds a request by any address of its chain. `forFrame(frameId)` and `all()` return one record per request, in the order they began.
- `whenQuiet(quietMs, signal?)` resolves once no request has started or ended for `quietMs` and none is pending. A WebSocket and an event stream do not count as pending, and a request that has been pending for `stuckMs` (10 seconds, counted from the start of its latest redirect hop, however much data it has sent) is listed by `stuck()` and ignored, so a response that never ends cannot block the page. `table.stop()` makes a waiting `whenQuiet` reject with `CdpError('closed')`. A session that leaves (the `gone` signal given to `watch`) fails what it still had pending. A response body that the page never reads can leave a `fetch` pending, so a page of that kind is quiet only after `stuckMs`.
- The table stops recording new requests at `maxRecords` (50,000) or after 32 Mi characters of stored addresses, and then reports `truncated`. An address is stored up to 65,536 characters, and `byUrl` never matches one of 65,536 or more. `ignoredEvents` counts events that it dropped: those of a session it does not watch, of a request it does not hold, and those without an address. A request pending only because its body was never read is the page's doing, and `stuck()` lists it. Words of Chrome (types, mime types, errors) are kept to 256 characters.
- Chrome 158 sends no request event for a `Network.loadNetworkResource` read, a WebRTC connection or a TURN allocation, so the table cannot list them.

## Navigating and waiting

`navigate(tab, url, options)` opens an address in the page of a capture and waits until the page is ready to copy. `tab` holds the client, the context, the opened page and the request table that watches it. Only `http:` and `https:` addresses are accepted; any other scheme, or text that is not a URL, is `INVALID_INPUT` before Chrome is asked anything. The result is `{ finalUrl, status, mimeType, stopReason, losses }`.

- **Order.** The call denies downloads for the context (`Browser.setDownloadBehavior`), sends `Page.navigate`, checks the document's request in the table, waits for the load event, then waits for a quiet network. Asked before the first request, `whenQuiet` reads a silent table as a quiet page, so the quiet wait starts only after the document request is seen. The final address is read from the navigation history at the end, so a client redirect is followed.
- **Failures.** A refused navigation, a failed document request, an HTTP status of 400 or more (D73), a download, a document that is not HTML and a page that ends on Chrome's error page are `NAVIGATION`, with Chrome's own text or the status in the message. No certificate error is ever bypassed. A navigation that commits no document by the load limit (or the deadline, if that comes first) is `TIMEOUT_NO_SNAPSHOT`, and the navigation is stopped.
- **Timeouts.** `timeouts.loadMs` (30 seconds) runs from the start of the navigation to the load event. `settleMs` (3 seconds) runs from the load event to a network that has been quiet for 500 ms. `totalMs` (60 seconds) is the whole capture, and every wait ends at `totalMs` less a quarter, which is kept for the copy, the fetches and the pack. Pass `startedAt` (`performance.now()` when the capture began) so that starting Chrome counts: a first start has taken 17 seconds. All of these numbers are proposals that the stated-page-size step may change.
- **Outcomes.** A load that fires and a network that goes quiet give `stopReason: 'settled'`. A wait that reaches its limit with a document on show gives `'load-timeout'` or `'settle-timeout'` and the loss `wait-timed-out`, which makes the file `partial`. A navigation inside the quiet wait, such as a client redirect, starts that wait again; the load wait is not repeated.
- **Scripts off.** The waits use only host timers and protocol events: the `load` lifecycle event of the committed document, the request table and `Page.frameNavigated`. Nothing runs in the page, so they behave the same when page timers never fire.

`resolvePageSettings(client, { javascript, viewport, version })` checks the options and reads Chrome's own user agent once. `applyPageSettings(target, settings)` applies them to one target and belongs in the setup (`onTarget`) of the page and of each frame, before Chrome lets it run. Scripts off (`Emulation.setScriptExecutionDisabled`) and the user agent go to the page and every frame, whatever its process. The viewport (1280 by 800 by default, scale 1) goes to the page only, because a frame's width is its element's. A worker gets the token through `Network`. A popup, a shared worker and a service worker get nothing: they are outside the capture, and the proxy decides what they reach (D88). The override changes the user agent only, not the client hints.

The user agent is Chrome's own string, `HeadlessChrome` included, followed by `packmein/<version> (+https://github.com/permpress/packmein)` (D83). The token is always on, and the caller cannot add a suffix.

## Copying the top frame

`captureTopFrame(tab, url, options)` opens `url` in the page of a capture and copies the top frame through the injected bundle of `@packmein/browser`. `packTopFrame(tab, url, { sink, version, ... })` does that and then calls `pack` on the route `chrome`, with the walk's losses, `getters` and `flags` and the final address of the navigation. It releases what it made on success, failure and abort. The tab, its context and its target tree stay the caller's.

- **Where the walk runs.** The install script is registered with `Page.addScriptToEvaluateOnNewDocument`, a random `worldName` and `runImmediately`, before the navigation, so it saves the DOM getters at document start in an isolated world that page script cannot reach (D22). The world, the hook and the property that holds the result are named by 16 random bytes each, per capture. No walk runs in the page's own world: a page that replaces `Object.getOwnPropertyDescriptor` there breaks only itself.
- **Finding the world.** `watchWorld` follows `Runtime.executionContextCreated` for the main frame and the world's name, and forgets a context when its document goes. When no context exists after the wait (a document that was loaded before the script was registered), the driver makes the world with `Page.createIsolatedWorld` and runs the install script in it. An isolated world has its own copies of the DOM prototypes, so the walk is still clean, and `getters` stays `isolated`. Chrome 158 runs the early script in its isolated world even with page scripts off, so that case needs no fallback; the fallback itself is tested on a fake session only, because `captureTopFrame` always navigates.
- **The hook is checked first.** Before any walk the driver reads the property descriptor of the hook in that world: it must be a frozen object, not writable, not configurable and not listed. Otherwise the call fails with `CdpError('hook-missing')` and nothing is walked. The public name of that failure is the owner's to decide; callers see a plain error with a reason until then.
- **Reading the result.** The walk's JSON text is kept in the world under a third random name and read back by `Runtime.evaluate` in slices of at most 4 MiB characters (`SLICE_CHARS`), then removed, also on failure. A slice never ends between the two halves of a surrogate pair, because Chrome would turn a lone half into U+FFFD. The text comes back byte for byte. The largest result measured was 68.5 million characters (a page of 45,000 small elements and sixty texts of one million characters), copied in about 7 seconds on a heavily loaded laptop.
- **One document.** The walk's own `url` must equal the address that the wait ended on, and each read goes to one context. A navigation between the wait and the walk fails with `NAVIGATION` and returns no record. A crash (`Inspector.targetCrashed`) ends the copy at once with `NAVIGATION`. A page that stops answering ends with `NAVIGATION` at the client's command timeout. An aborted signal gives `ABORTED`.
- **The Chrome verifier.** `chromeVerifier(client)` returns `{ verify, close }`. It opens an empty page in a context of its own at the first verdict, turns page scripts off there and parses the skeleton with `parseTree` in an isolated world. The captured page never reads the file that is judged against it. The text goes in one message, so a skeleton over 32 Mi characters (`MAX_SKELETON_CHARS`, a third of the message that hung the driver in research E8) is refused with `INVALID_INPUT` and nothing is written. The tree comes back through the same slice reader.

Not here: child frames, closed shadow roots, resource bytes (a page with images is `partial` with `resource-unreadable` until they come), cookies, scroll and the options check.

## Names re-exported from core

`@packmein/node` and `@packmein/cli` may not depend on `@packmein/core`, so this package re-exports the names they need from `src/reexports.ts`.

A waiting command holds a timer, so a client with unanswered commands keeps Node running for up to `timeoutMs`. When the connection fails with an error, waiting commands reject with that error as it came, not wrapped in a `CdpError`.

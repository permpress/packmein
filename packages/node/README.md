# @packmein/node

`@packmein/node` finds an installed Chromium browser, starts it headless in a new temporary profile, and hands back a `CdpConnection` over the browser's pipes. It can also connect to a Chrome that someone else started, over a WebSocket. As of December 2026 it is private and unpublished, and anything here may change. It downloads no browser.

```ts
import { CdpClient } from '@packmein/cdp'
import { launchChrome } from '@packmein/node'

const { connection, version, close } = await launchChrome()
const client = new CdpClient(connection)
try {
  console.log(version.full, await client.send('Browser.getVersion'))
} finally {
  await close()
}
```

## Which Chrome

`findChrome({ browser? })` uses `browser` if it names an executable file. Otherwise it tries Google Chrome and Chromium under `/Applications` on macOS, then `google-chrome`, `google-chrome-stable`, `chromium` and `chromium-browser` in each `PATH` folder, `/usr/bin` and `/snap/bin`. When it finds none, `NO_BROWSER` lists every place it looked. Windows is not supported: no test runs there, and its processes have no group to end.

The promise is Chrome 158 (the version CI runs) and newer. `MIN_CHROME_MAJOR` holds the number, and an older browser is refused with `NO_BROWSER` before it is started. Older versions may work and are not tested. Only Chromium browsers are supported; Edge and Brave are untested.

## What a launch does

- It makes a profile folder with `mkdtemp` under `TMPDIR`, so each launch has a profile of its own. It never uses a person's own profile.
- It starts Chrome in a process group of its own, with an environment of `PATH`, `HOME`, `TMPDIR` and `LANG` only. A proxy variable or a token in the caller's environment does not reach Chrome.
- The switches and the profile preferences stop Chrome's own calls to Google. They are in `src/launch.ts`, each with its reason.
- It asks `Browser.getVersion` and waits `launchMs` (30,000 by default) for the answer. A browser that exits, stays silent, or answers without a product is killed, its profile is removed, and the call raises `NO_BROWSER` with the end of its error output (at most 4,000 characters).
- `close()` sends `Browser.close`, waits up to 2 seconds, kills the whole process group, then removes the profile. It is safe to call twice and after a crash. It rejects once when the profile could not be removed.
- When the caller's process is killed, Chrome leaves because its pipes close. The profile is not removed then.

## Cookies

`launchChrome({ cookies })` and `cookiePolicy(cookies)` cover two of the four values of the `cookies` option. A cookie file and a dedicated profile are `UNSUPPORTED_OPTION` here for now, and a value that holds more than one key is `INVALID_INPUT`.

- `'isolated'` is the default. Each capture makes a browser context of its own (`createContext`, from `@packmein/cdp`). Chrome keeps that context's cookies in memory and drops them when the context is disposed, so a second capture starts with none, and two captures at once share none. Nothing is read from or written to a profile beyond Chrome's own temporary one.
- `'off'` means Chrome sends no `Cookie` header and stores no cookie. That holds for every request and script, including workers, frames, redirects and beacons. Only a Chrome that packmein starts can run with cookies off. `launchChrome` writes the profile preference `profile.default_content_setting_values.cookies = 2` into `Default/Preferences` before Chrome starts, and it applies to every context of that browser. A supplied Chrome (`connectEndpoint`) refuses it with `UNSUPPORTED_OPTION`.

`'off'` changes how some pages render. With cookies blocked, Chrome 158 throws `SecurityError` from `localStorage`, `sessionStorage` and the Cache API, fails IndexedDB, and registers no service worker. Some pages then render differently: in the E3 experiment BBC News showed 129 characters of main text instead of about 7,500. A capture reports the informational loss `storage-disabled` (`cookiePolicy('off').losses`) whether or not the page used storage, and the file stays `complete`.

`cookiePolicy` returns what a capture needs: the `preferences` for the launcher, `expectsNoCookies`, and the `losses`. After the page has loaded, a capture with `expectsNoCookies` calls `requireNoStoredCookies(client, context)` from `@packmein/cdp`. Chrome's setting is private and may change in a release, so a cookie in the context fails the capture with a `CdpError` of kind `cookies-stored`, which names domains and never cookie names or values. `cookies-stored` is a plain failure with a reason, not a public error code. No protocol command stops cookies instead of this preference: six other protocol and header methods that E3 tried all failed, and the settings page, which worked, is private.

The check sees only cookies that exist when it runs. A cookie that Chrome sets and then deletes escapes it. `launchChrome` returns the policy it used as `cookies`, and a capture takes the check and the loss from there.

Not tested: HTTPS, HTTP/2, partitioned cookies, third-party blocking differences and Chrome versions other than 158.

## The sandbox

A Chrome that runs as root on Linux cannot start its sandbox. `launchChrome` does not turn the sandbox off for you: it raises `NO_BROWSER` and names the option. `noSandbox: true` adds `--no-sandbox`. It removes the protection between a hostile page and the machine, so set it only inside a container or a machine that is itself the boundary. It is never a default.

## The pipe

`pipeConnection(browser, { maxMessageBytes })` frames messages with a NUL byte over descriptors 3 and 4. It counts the bytes of each message as the chunks arrive. Past `maxMessageBytes` (96 MiB by default) it drops the pieces and closes with a `PipeCloseError` whose `reason` is `message-too-large`, before the message is joined into text. The client's `maxMessageChars` stays as a second check. Other close reasons are `browser-exited` and `spawn-failed`.

## Spool and sinks

`fileSpool(directory, { maxBytes? })` is a `Spool` that keeps each resource in a file, so a large page does not live in memory. It makes a folder of mode 0700 under `directory`, with files of mode 0600, and `release()` removes the folder (a second call does nothing). `maxBytes` bounds the bytes held at once and defaults to 4 GiB; a write past it fails with `INVALID_INPUT` and the spool stays usable. No option picks the folder for you yet, so pass one on a disk with room, because a page of 200 MiB can fill a small `tmpfs`; `TMPDIR` is the usual choice.

`fileSink(path)` writes the packed file safely. It writes to `<path>.<random>.partial` beside `path`, and `close()` renames it over `path`, so a reader never sees half a file and an old file stays until the new one is complete. Call `close()` after `pack` returns and `discard()` when anything failed. A symbolic link at `path` is replaced and its target is not touched. A missing folder or a directory at `path` is refused before any capture work starts. The new file has mode 0600.

`streamSink(writable)` writes to a stream such as `process.stdout`, one write at a time, waiting until the stream takes the bytes. A closed pipe rejects the write. It does not end the stream. It keeps an error listener on the stream until `detach()`, so call `sink.detach()` in a `finally` when the run is over.

```ts
// Make the sink first: `pack` releases the spool, so a spool made before a failing sink would leak.
const sink = await fileSink('page.html')
const spool = await fileSpool(tmpdir())
try {
  await pack(items, { verify, sink, spool, route: 'chrome', version })
  await sink.close()
} catch (error) {
  await sink.discard()
  throw error
}
```

## A Chrome that someone else started

`connectEndpoint(url, { connectMs?, maxMessageBytes?, cookies? })` connects to the WebSocket address of a running Chrome, for example the `webSocketDebuggerUrl` in the answer of `http://127.0.0.1:9222/json/version`, or the `DevToolsActivePort` file of a Chrome started with `--remote-debugging-port`. It returns the same `{ connection, version, close }` as `launchChrome`. The connection uses the runtime's built-in `WebSocket`, so no package is added.

```ts
const { connection, version, close } = await connectEndpoint(
  'ws://127.0.0.1:9222/devtools/browser/<id>',
)
const client = new CdpClient(connection)
const context = await createContext(client)
try {
  // capture in the context
} finally {
  await context.dispose()
  await close()
}
```

- Only `wss:` addresses and `ws:` addresses on this machine (`localhost`, `127.x.x.x`, `[::1]`) are accepted. Cookie values and the control of a browser must not cross a network in clear text. Any other address is `INVALID_INPUT`, as is an address with a user name or a password, an `http:` address, and one with no path. Errors name the scheme, host and port only, never the path or query, which may hold a token.
- Any path is accepted, because a hosted browser has its own. A page address (`/devtools/page/<id>`) connects but cannot create contexts.
- A refused connection, a server that is not Chrome (its product must be `Chrome` or `HeadlessChrome`), a Chrome older than `MIN_CHROME_MAJOR`, and a browser that stays silent for `connectMs` (10,000 by default, covering the connection and `Browser.getVersion`) are `NO_BROWSER`.
- `close()` closes the socket and nothing else. It waits 2 seconds for the server to answer the close. The built-in `WebSocket` cannot be destroyed, so a server that never answers leaves the socket open and the process running; a command line must exit on its own. It never sends `Browser.close`, and it does not remove the context: the caller disposes it first, and a connection that ends takes its `disposeOnDetach` contexts with it.
- `cookies: 'off'` and `cookies: { profile }` are `UNSUPPORTED_OPTION` (`unsupportedForEndpoint` names them). `isolated` works. A cookie file is refused for now, as it is by `launchChrome`. Whether `allowPrivateNetwork: false` can be honoured on a supplied Chrome is decided elsewhere (D36): it needs a proxy that the browser can reach.
- A context isolates cookies and storage. It does not isolate CPU, memory, or the other tabs on that Chrome, and a capture can slow or disturb them.

### Message limit

`websocketConnection(socket, { maxMessageBytes })` counts the bytes of each text frame (96 MiB by default) before it passes the text on. A frame over the limit closes the socket with code 4000 and the text `message-too-large`, and its text is neither delivered nor kept in an error. A binary frame closes it too. Close reasons are on `WebSocketCloseError.reason`: `message-too-large`, `binary-frame`, `listener-failed`, `connection-lost` and `closed-by-browser`.

The runtime builds a frame, and unpacks it if it was compressed, before the adapter sees it, so the check bounds what is delivered and not the memory that one frame takes. The adapter cannot stop a frame early. Node's `WebSocket` took a 127 MiB message and dropped the connection at 129 MiB (E3). Bun took a 40 MiB message whole in the unit test; its own limit is not measured. A drop without a close frame is code 1006, and `connection-lost` says that a message may have been too large. The chunks of 8 MiB or less that the byte retrieval uses stay far below either limit.

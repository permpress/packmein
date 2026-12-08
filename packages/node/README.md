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
- The switches and the profile preferences stop Chrome's own calls to Google and send its traffic through the egress proxy (next section). They are in `src/launch.ts`, each with its reason. The launcher never switches off `IsolateSandboxedIframes`.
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

## Which addresses a page may reach

`classifyAddress`, `isPublicAddress`, `isMetadataAddress`, `policyAllows` and `resolveChecked` are the two parts of the egress policy that need no network: the table that says which addresses are public, and a resolver that checks every answer for a name. They are in `src/egress/`. The proxy that applies them to Chrome's traffic is described in the next section.

**The table.** `classifyAddress` returns `public`, `local`, `reserved`, `metadata` or `unparseable`. Only `public` is allowed by default. With `allowPrivateNetwork` (`policyAllows`), `local` is allowed too: loopback, `0.0.0.0/8`, private, shared (`100.64.0.0/10`), `fc00::/7`, `fe80::/10` and `fec0::/10`. `reserved` (multicast, documentation, benchmarking, `240.0.0.0/4`, `2001::/23`, `3fff::/20` and the other ranges in the table) and `metadata` are never allowed. The ranges come from the IANA special-purpose registries for [IPv4](https://www.iana.org/assignments/iana-ipv4-special-registry) and [IPv6](https://www.iana.org/assignments/iana-ipv6-special-registry).

- An IPv6 address that holds an IPv4 address (mapped, NAT64 `64:ff9b::/96` and 6to4) is judged by the IPv4 address inside it. `64:ff9b:1::/48` is refused whole.
- Outside `2000::/3`, the only block of global unicast addresses today, an IPv6 address is refused, so a range missing from the table is still a refusal.
- Metadata addresses are four ranges and two single addresses. The ranges are `169.254.0.0/16` (AWS, Google Cloud, Azure, OpenStack, Tencent), `fd00:ec2::/32` (AWS), `fd20:ce::/32` (Google Cloud) and `fd00:c1::/32` (Oracle Cloud). The single addresses are `168.63.129.16` and `100.100.100.200`. The rule is separate from the private-network rules: it refuses `168.63.129.16` although that address is public, and it applies in every mode and to wrapped forms. Even with `allowPrivateNetwork`, a private network that serves its own traffic from `169.254.0.0/16` becomes unreachable.
- `::/96` (apart from `::` and `::1`), `::ffff:0:0:0/96` and an ISATAP identifier (`::5efe:a.b.c.d`) are refused whatever IPv4 address they hold, because a host does not route them and may tunnel them. `0.0.0.0` is `local`: it reaches loopback.
- The parser accepts only a plain dotted quad or a plain IPv6 address. `127.1`, `0x7f000001`, leading zeros, brackets and zone ids are `unparseable`.

**The resolver.** `resolveChecked(name, lookup, policy)` returns the addresses that the caller may connect to, or the reason for a refusal. It refuses an invalid name, `localhost` and `*.localhost` (unless `allowPrivateNetwork`), and a legacy numeric form such as `2130706433`, all before any lookup. A name is lower-cased and loses one trailing dot. A literal is judged without a lookup. A name is looked up once with `{ all: true, verbatim: true }`, and one private answer refuses the whole name: a filtered answer would let a page's name resolve differently in Chrome and in the proxy. A lookup error, an empty answer and a hostile answer (not a list, not a string) are refused. The caller connects to one of the returned addresses and looks nothing up again, so a name cannot be rebound between the check and the connection.

The module holds no port rule: Chrome's own list of restricted ports applies. It reads no environment variable. It has no timeout and no bound on concurrent lookups: `dns.lookup` uses the libuv thread pool (4 threads by default) and cannot be cancelled. The proxy bounds them.

What the table cannot know, and the proxy or its caller must handle:

- The capture host's own public addresses (a cloud VM without NAT) are `public` to it, so a service bound to every interface is reachable under them.
- A network that numbers internal hosts from public space.
- A NAT64 prefix that an operator chose inside `2000::/3` instead of `64:ff9b::/96`.
- A resolver answer carries a `family`; the proxy connects by the address text only and never reads it.

## The proxy that holds Chrome to the policy

`launchChrome` starts a SOCKS5 proxy (`startEgressProxy`, `src/egress/proxy.ts`) before it starts Chrome, points Chrome at it, and stops it when the browser is closed, or when the launch fails. `--proxy-server=socks5://127.0.0.1:<port>`, `--proxy-bypass-list=<-loopback>` and `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1` send every connection, those to loopback too, to the proxy and leave Chrome no name to resolve. `--disable-quic` and the WebRTC preference `disable_non_proxied_udp` (also as `--force-webrtc-ip-handling-policy`) close QUIC and the WebRTC UDP path. WebTransport (HTTP/3 over UDP) is not tested.

**What the proxy does.** It reads the greeting and a CONNECT request for a name. Chrome sends every destination as a name, address literals included. It refuses a request for any other command or address type, for port 0, for bytes sent before its answer, and for a handshake that is not SOCKS5 or runs over 519 bytes. It looks the name up once with `resolveChecked`, refuses it when any answer breaks the policy, and connects to the first of at most three checked addresses that answers, by address text, so a name cannot be rebound between check and connect. After the connection is made it judges the peer's address again. Each refusal is logged as `{ name, port, reason, addressClass?, at }`; `launchChrome(...).refused()` returns the latest 1,000. The name in the log is cut to 253 characters of letters, digits and `_.:-`.

**Limits.** The defaults are at the top of `src/egress/proxy.ts`:

| What                                      | Limit                                                     |
| ----------------------------------------- | --------------------------------------------------------- |
| From the first byte to a complete request | 10 s                                                      |
| A name lookup, queue time included        | 10 s; at most 3 at once; at most 256 waiting, then `busy` |
| One connect                               | 10 s                                                      |
| A tunnel with no traffic                  | 300 s                                                     |
| Clients at once                           | 1,024; one more is closed without an answer               |

The lookup bound is shared by every proxy that loads this module in the process, and each proxy may hold all but one of the slots, so one page's hung names cannot starve another capture. A lookup that outlives its wait keeps its place until it ends, because it still holds a thread of the process's pool, which the host's own file reads share. The proxy stops with the browser, also when Chrome crashes. A handshake and a refusal each have a deadline that a trickle of bytes cannot extend, and a connect under way when `close()` is called ends at its own time limit.

**What a refusal looks like to Chrome.** The proxy answers "not allowed" for the policy and "host unreachable" for a dead name, and Chrome reports `net::ERR_SOCKS_CONNECTION_FAILED` for both. A navigation can also end as `ERR_ABORTED`, and a public address that Chrome first tried over https can end as `ERR_BLOCKED_BY_CLIENT`. `blockedFrom(refused, { url, errorText, startedAt, endedAt })` therefore decides from the log, for any `net::ERR_` failure: the policy must have refused the same host and port within the request's window. It returns a `BLOCKED_ADDRESS` error whose message names the host and the kind of range (`private or local`, `reserved`, `metadata`, `numeric form`), never the whole address. `@packmein/cdp` counts a subresource that fails with `ERR_SOCKS_CONNECTION_FAILED` as `blocked`; it cannot read the log, so a host that is down is `blocked` there too.

**`allowPrivateNetwork: true`.** The proxy still runs. It admits loopback and private ranges and refuses cloud metadata addresses. The proxy has no credentials, because Chrome rejects SOCKS5 passwords. While a capture runs, any process on the machine can use it: with the option off it can fetch public pages and nothing more, and with the option on it is a relay into the private network. It listens on `127.0.0.1` only. The report of such a capture carries the informational loss `private-network-allowed` (a code of `@packmein/core`; the capture route that writes it is not built yet).

**What it does not stop.**

- Chrome's own restricted ports (`ERR_UNSAFE_PORT`): the proxy sees no request and adds no port rule.
- What the target tree cannot see: a popup or a shared worker is not attached (`cdp-targets.test.ts` fails if Chrome starts to). The proxy still refuses private addresses whatever opens the connection.
- A supplied Chrome (`connectEndpoint`): it has no proxy of ours.
- The capture host's own public addresses, and a resolver that answers differently for the proxy than for the host.
- A page's public requests: the proxy applies an address policy, not a per-address one, and it sees only the name and port of an HTTPS request.
- WebTransport: `--disable-quic` is expected to cover it, but no test shows that.
- Hints (preconnect, DNS prefetch) sent nothing in the tests, with `--disable-background-networking` on. Without it, a preconnect would reach the proxy and be judged like any connection.

**For the test harness.** `@packmein/node/harness` is a second entry that `index.ts` does not re-export: `launchChromeVia` (the launcher with a route of its own, a temporary folder and test-only feature switches), `startEgressProxy` with an injected resolver and connector, and `chromeSwitches`. The harness starts every Chrome through it, so the switch list exists once. No environment variable changes the policy.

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

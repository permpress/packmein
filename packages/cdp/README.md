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

## Names re-exported from core

`@packmein/node` and `@packmein/cli` may not depend on `@packmein/core`, so this package re-exports the names they need from `src/reexports.ts`.

A waiting command holds a timer, so a client with unanswered commands keeps Node running for up to `timeoutMs`. When the connection fails with an error, waiting commands reject with that error as it came, not wrapped in a `CdpError`.

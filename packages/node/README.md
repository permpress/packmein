# @packmein/node

`@packmein/node` finds an installed Chromium browser, starts it headless in a new temporary profile, and hands back a `CdpConnection` over the browser's pipes. As of December 2026 it is private and unpublished, and anything here may change. It downloads no browser.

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

## The sandbox

A Chrome that runs as root on Linux cannot start its sandbox. `launchChrome` does not turn the sandbox off for you: it raises `NO_BROWSER` and names the option. `noSandbox: true` adds `--no-sandbox`. It removes the protection between a hostile page and the machine, so set it only inside a container or a machine that is itself the boundary. It is never a default.

## The pipe

`pipeConnection(browser, { maxMessageBytes })` frames messages with a NUL byte over descriptors 3 and 4. It counts the bytes of each message as the chunks arrive. Past `maxMessageBytes` (96 MiB by default) it drops the pieces and closes with a `PipeCloseError` whose `reason` is `message-too-large`, before the message is joined into text. The client's `maxMessageChars` stays as a second check. Other close reasons are `browser-exited` and `spawn-failed`.

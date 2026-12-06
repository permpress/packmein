// Opens a clean local page through the harness's isolated Chrome N times and counts runs that throw.
// usage: node chrome.ts <label> <runs> [session|live]
// session = openChromeSession (in-chrome.ts); live = openLivePage (watchIsolated, checks after the browser is killed)
import { createServer, type AddressInfo } from 'node:http'
import { loadavg } from 'node:os'
import { openLivePage } from '../../packages/harness/src/open-live.ts'
import { openChromeSession } from '../../packages/harness/src/in-chrome.ts'

const [label = 'run', runsArg = '10', mode = 'session'] = process.argv.slice(2)
const runs = Number(runsArg)
const page = `<!doctype html><meta charset=utf-8><title>clean</title><link rel=stylesheet href=/a.css>
<img src=/i.svg width=20 height=20><script src=/a.js></script><body><h1>Clean</h1><p>Text.</p>
<a href="/other">other</a>`
const server = createServer((req, res) => {
  if (process.env.LOG_REQUESTS) console.log(JSON.stringify({ at: Date.now(), request: req.url, socket: req.socket.remotePort }))
  const type = req.url?.endsWith('.css') ? 'text/css' : req.url?.endsWith('.js') ? 'text/javascript'
    : req.url?.endsWith('.svg') ? 'image/svg+xml' : 'text/html'
  res.setHeader('content-type', type)
  res.end(req.url === '/a.css' ? 'h1{color:red}' : req.url === '/a.js' ? 'window.x=1' :
    req.url === '/i.svg' ? '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>' : page)
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
let failures = 0
// STALL_MS: block this process's event loop for that long at a random moment of each run, as a
// process that is busy (or starved of CPU) does while Chrome carries on.
const stallMs = Number(process.env.STALL_MS ?? 0)
const stallSpan = Number(process.env.STALL_SPAN_MS ?? 4000)
for (let i = 1; i <= runs; i++) {
  const load = loadavg()[0]?.toFixed(1)
  const started = Date.now()
  let outcome = 'ok'
  const stall = stallMs > 0 ? setTimeout(() => { const end = Date.now() + stallMs; while (Date.now() < end); }, Math.random() * stallSpan) : undefined
  try {
    if (mode === 'live') await openLivePage(`${origin}/`, [origin])
    else {
      const session = await openChromeSession({ url: `${origin}/`, localOrigins: [origin] })
      await session.evaluate('document.title')
      await session.close()
    }
  } catch (error) {
    outcome = String((error as Error).message).slice(0, 200)
    failures++
  }
  clearTimeout(stall)
  console.log(JSON.stringify({ label, mode, run: i, load, ms: Date.now() - started, outcome }))
}
console.log(JSON.stringify({ label, summary: true, runs, failures, load: loadavg()[0]?.toFixed(1) }))
server.close()

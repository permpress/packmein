// A CPU load generator: keeps `workers` busy-loop child processes alive for `seconds`, only while the
// one-minute load average is under `ceiling` (so that it adds nothing when others already load the machine).
// usage: node load.ts <workers> <seconds> <ceiling>
import { spawn } from 'node:child_process'
import { loadavg } from 'node:os'
if (process.argv[2] === 'busy') { for (;;) Math.sqrt(Math.random()) }
const [workers = 8, seconds = 600, ceiling = 16] = process.argv.slice(2).map(Number)
const children = new Set<ReturnType<typeof spawn>>()
const end = Date.now() + seconds * 1000
const tick = setInterval(() => {
  const wanted = (loadavg()[0] ?? 0) < ceiling ? workers : 0
  while (children.size < wanted) {
    const child = spawn(process.execPath, [process.argv[1] as string, 'busy'], { stdio: 'ignore' })
    children.add(child); child.on('exit', () => children.delete(child))
  }
  if (wanted === 0) for (const c of children) c.kill()
  if (Date.now() > end) stop()
}, 2000)
function stop() { clearInterval(tick); for (const c of children) c.kill(); process.exit(0) }
process.on('SIGTERM', stop); process.on('SIGINT', stop)

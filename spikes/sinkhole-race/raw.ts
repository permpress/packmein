// Raw-socket probes of the sinkhole: when does a connection read as refused?
import { connect, createServer, type AddressInfo } from 'node:net'
import { startSinkhole } from '../../packages/harness/src/sinkhole.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const upstream = createServer((s) => s.on('data', () => {}).on('error', () => {}))
await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r))
const upPort = (upstream.address() as AddressInfo).port

const name = Buffer.from('127.0.0.1')
const portBytes = Buffer.alloc(2)
const greeting = Buffer.from([5, 1, 0])
const request = (port: number, host = name) => {
  const p = Buffer.alloc(2); p.writeUInt16BE(port)
  return Buffer.concat([Buffer.from([5, 1, 0, 3, host.length]), host, p])
}
void portBytes

async function probe(label: string, pieces: Buffer[], delay: number, port = upPort) {
  const sink = await startSinkhole([`http://127.0.0.1:${upPort}`])
  const sock = connect(sink.port, '127.0.0.1')
  sock.on('error', () => {}); sock.on('data', () => {})
  await new Promise((r) => sock.once('connect', r))
  const log: unknown[] = []
  const check = (after: string) => log.push({ after, notPassedOn: sink.notPassedOn(), arrivals: sink.arrivals() })
  await sleep(20) // let the server see the socket
  check('connected, nothing sent')
  for (const [i, piece] of pieces.entries()) {
    await sleep(delay)
    check(`before piece ${i} (after ${delay} ms)`)
    sock.write(piece)
    await sleep(20)
    check(`after piece ${i} (+20 ms)`)
  }
  console.log(JSON.stringify({ probe: label, delay, port, log }))
  sock.destroy(); await sink.close()
}

// Pieces: split the greeting byte by byte, then request in two parts.
const req = request(upPort)
for (const delay of [0, 10, 100, 1000]) {
  await probe('silent', [], delay)
  await probe('greeting-then-request', [greeting, req], delay)
  await probe('greeting-in-bytes', [greeting.subarray(0, 1), greeting.subarray(1, 2), greeting.subarray(2), req], delay)
  await probe('request-in-halves', [Buffer.concat([greeting, req.subarray(0, 6)]), req.subarray(6)], delay)
  await probe('bad-destination', [greeting, request(1)], delay, 1)
}
// Silent connection kept open to the end: reported at close.
const sink = await startSinkhole([`http://127.0.0.1:${upPort}`])
const s = connect(sink.port, '127.0.0.1'); s.on('error', () => {})
await sleep(1500)
console.log(JSON.stringify({ probe: 'silent-1500ms', notPassedOn: sink.notPassedOn() }))
s.destroy(); await sink.close()

// Variant probe: a silent connection after the bounded wait, and one that names itself during the wait.
{
  const sink = await startSinkhole([`http://127.0.0.1:${upPort}`])
  const silent = connect(sink.port, '127.0.0.1'); silent.on('error', () => {})
  await sleep(50)
  const started = Date.now()
  await sink.settled?.(300)
  console.log(JSON.stringify({ probe: 'silent-after-settled(300)', waitedMs: Date.now() - started, lenient: sink.notPassedOn(), strict: sink.notPassedOn({ strict: true }) }))
  silent.destroy(); await sink.close()
  const sink2 = await startSinkhole([`http://127.0.0.1:${upPort}`])
  const slow = connect(sink2.port, '127.0.0.1'); slow.on('error', () => {}); slow.on('data', () => {})
  await new Promise((r) => slow.once('connect', r)); await sleep(50)
  setTimeout(() => { slow.write(greeting); setTimeout(() => slow.write(request(upPort)), 100) }, 200)
  const started2 = Date.now()
  await sink2.settled?.(2000)
  console.log(JSON.stringify({ probe: 'slow-names-itself-during-settled(2000)', waitedMs: Date.now() - started2, strict: sink2.notPassedOn({ strict: true }) }))
  slow.destroy(); await sink2.close()
}
upstream.close()

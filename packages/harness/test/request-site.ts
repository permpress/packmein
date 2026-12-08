// A small site for the request-table tests: pages and files held in memory, served on two origins
// (127.0.0.1 and localhost, one port) so that frames cross origins, with the redirects, cache
// headers and hanging answers that the fixture server does not have. Local only, like the fixtures.
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { crc32 } from 'node:zlib'

export interface SiteFile {
  status?: number
  type?: string
  body?: string | Buffer
  headers?: Record<string, string | string[]>
  /** Answer with the headers and a part of the body, then never end; the connection stays open until the site closes. */
  hang?: boolean
  /** Never answer at all, not even with headers. */
  silent?: boolean
  /** Wait this long before answering. */
  delayMs?: number
  /** Changes the answer for one request, as a server that varies on a request header does. */
  vary?: (request: { accept: string | undefined; hit: number }) => Partial<SiteFile> | undefined
}

export interface Site {
  /** `[http://127.0.0.1:port, http://localhost:port]`. */
  origins: [string, string]
  /** How many times each path was asked for. */
  hits(path: string): number
  /** Every request that carried a `Cookie` header, in order: its path and the header. */
  cookieRequests(): Array<{ path: string; cookie: string }>
  /** The `User-Agent` of each request for `path`, in order. */
  userAgents(path: string): string[]
  close(): Promise<void>
}

/** One transparent PNG pixel. */
export const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)

/** A valid PNG with `extra` bytes of a private chunk before its end, so that Chrome reads the whole body. */
export function pngOfSize(extra: number): Buffer {
  const body = Buffer.concat([Buffer.from('prVt'), randomBytes(extra)])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(extra)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(body) >>> 0)
  const end = PIXEL.subarray(PIXEL.length - 12)
  return Buffer.concat([PIXEL.subarray(0, PIXEL.length - 12), length, body, checksum, end])
}

/** `files` gets the two origins, so that a page can name the other one; the origins have no other use. */
export async function startSite(files: (origins: [string, string]) => Record<string, SiteFile>) {
  const origins: [string, string] = ['', '']
  const served = new Map<string, number>()
  const agents = new Map<string, string[]>()
  const cookieRequests: Array<{ path: string; cookie: string }> = []
  const timers = new Set<NodeJS.Timeout>()
  const open = new Set<Duplex>()
  let table: Record<string, SiteFile> = {}
  const server = createServer((request, response) => {
    const path = (request.url ?? '').split('?')[0] as string
    served.set(path, (served.get(path) ?? 0) + 1)
    agents.set(path, [...(agents.get(path) ?? []), request.headers['user-agent'] ?? ''])
    const { cookie } = request.headers
    if (cookie !== undefined) cookieRequests.push({ path, cookie })
    const stored = table[path]
    const file = stored && {
      ...stored,
      ...stored.vary?.({ accept: request.headers.accept, hit: served.get(path) as number }),
    }
    const answer = () => {
      if (file === undefined) {
        response.writeHead(404, { 'content-type': 'text/plain' }).end('not found')
      } else if (
        file.headers?.etag !== undefined &&
        request.headers['if-none-match'] === file.headers.etag
      ) {
        // A revalidation of what the browser holds: no body.
        response.writeHead(304, { etag: file.headers.etag }).end()
      } else if (file.hang) {
        response
          .writeHead(200, { 'content-type': file.type ?? 'text/plain' })
          .write(file.body ?? 'a part')
      } else {
        response
          .writeHead(file.status ?? 200, {
            'content-type': file.type ?? 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            ...file.headers,
          })
          .end(file.body ?? '')
      }
    }
    if (file?.silent) return
    if (file?.delayMs === undefined) return answer()
    const timer = setTimeout(() => {
      timers.delete(timer)
      answer()
    }, file.delayMs)
    timers.add(timer)
  })
  // A WebSocket that gets no answer to its upgrade stays connecting for as long as the site lives.
  server.on('upgrade', (_, socket) => open.add(socket))
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const port = (server.address() as AddressInfo).port
  origins[0] = `http://127.0.0.1:${port}`
  origins[1] = `http://localhost:${port}`
  table = files(origins)
  return {
    origins,
    hits: (path: string) => served.get(path) ?? 0,
    cookieRequests: () => [...cookieRequests],
    userAgents: (path: string) => agents.get(path) ?? [],
    async close() {
      for (const timer of timers) clearTimeout(timer)
      for (const socket of open) socket.destroy()
      server.closeAllConnections()
      await new Promise<void>((done) => server.close(() => done()))
    },
  } satisfies Site
}

// A small site for the request-table tests: pages and files held in memory, served on two origins
// (127.0.0.1 and localhost, one port) so that frames cross origins, with the redirects, cache
// headers and hanging answers that the fixture server does not have. Local only, like the fixtures.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'

export interface SiteFile {
  status?: number
  type?: string
  body?: string | Buffer
  headers?: Record<string, string>
  /** Never answer; the connection stays open until the site closes. */
  hang?: boolean
}

export interface Site {
  /** `[http://127.0.0.1:port, http://localhost:port]`. */
  origins: [string, string]
  /** How many times each path was asked for. */
  hits(path: string): number
  close(): Promise<void>
}

/** One transparent PNG pixel. */
export const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)

/** `files` gets the two origins, so that a page can name the other one; the origins have no other use. */
export async function startSite(files: (origins: [string, string]) => Record<string, SiteFile>) {
  const origins: [string, string] = ['', '']
  const served = new Map<string, number>()
  const open = new Set<Duplex>()
  let table: Record<string, SiteFile> = {}
  const server = createServer((request, response) => {
    const path = (request.url ?? '').split('?')[0] as string
    served.set(path, (served.get(path) ?? 0) + 1)
    const file = table[path]
    if (file === undefined) {
      response.writeHead(404, { 'content-type': 'text/plain' }).end('not found')
    } else if (file.hang) {
      response.writeHead(200, { 'content-type': 'text/plain' }).write('a part')
    } else {
      response
        .writeHead(file.status ?? 200, {
          'content-type': file.type ?? 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          ...file.headers,
        })
        .end(file.body ?? '')
    }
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
    async close() {
      for (const socket of open) socket.destroy()
      server.closeAllConnections()
      await new Promise<void>((done) => server.close(() => done()))
    },
  } satisfies Site
}

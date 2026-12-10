import { readFile } from 'node:fs/promises'
import { createServer, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname } from 'node:path'
import { indexFiles, requestPath } from './files.ts'
import { FIXTURES_ROOT, fillOrigins, type Origins } from './manifest.ts'

const TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
}

export interface FixtureServer {
  /** Two origins that serve the same files: one on 127.0.0.1 and one on localhost. */
  origins: Origins
  /** The path of each request so far, without its query. */
  requestedPaths(): string[]
  close(): Promise<void>
}

/** A request under this prefix gets the file behind it only with the gate cookie. */
const GATED_PREFIX = '/gated'
/** A request under this prefix gets the file behind it with a header that lets any origin read it. */
const OPEN_PREFIX = '/cors'
const GATE_COOKIE = 'gate=open'
/** A request for a stylesheet under this prefix is sent on to the same path without it, so that a sheet's address and its answer's differ. */
const REDIRECT_PREFIX = '/redirect'

/** Which file a request names and who may have it: `gated` needs the cookie, `open` is readable by any origin. */
function routeOf(path: string): { path: string; access: 'gated' | 'open' | 'plain' } {
  if (path.startsWith(`${GATED_PREFIX}/`)) {
    return { path: path.slice(GATED_PREFIX.length), access: 'gated' }
  }
  if (path.startsWith(`${OPEN_PREFIX}/`)) {
    return { path: path.slice(OPEN_PREFIX.length), access: 'open' }
  }
  return { path, access: 'plain' }
}

const hasGateCookie = (cookies: string | undefined): boolean =>
  cookies?.split(';').some((cookie) => cookie.trim() === GATE_COOKIE) === true

// A request can only name a file in the index, so no request path ever reaches the file system.
function serve(files: Map<string, string>, origins: Origins, requested: string[]): RequestListener {
  return async (request, response) => {
    const requestedPath = requestPath(request.url ?? '')
    requested.push(requestedPath)
    if (requestedPath.startsWith(`${REDIRECT_PREFIX}/`) && requestedPath.endsWith('.css')) {
      response.writeHead(302, { location: requestedPath.slice(REDIRECT_PREFIX.length) }).end()
      return
    }
    const { path, access } = routeOf(requestedPath)
    if (access === 'gated' && !hasGateCookie(request.headers.cookie)) {
      response.writeHead(403, { 'content-type': 'text/plain' }).end('the gate cookie is missing')
      return
    }
    const file = files.get(path)
    if (file === undefined) {
      response.writeHead(404, { 'content-type': 'text/plain' }).end('not found')
      return
    }
    const type = TYPES[extname(file)] ?? 'application/octet-stream'
    try {
      const bytes = await readFile(file)
      // Only the textual types carry a character set, and only they get the origins filled in.
      const body = type.includes('charset') ? fillOrigins(bytes.toString('utf8'), origins) : bytes
      // Browsers refuse a font from another origin without this header.
      if (type === 'font/ttf' || access === 'open')
        response.setHeader('access-control-allow-origin', '*')
      response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(body)
    } catch {
      response.writeHead(500, { 'content-type': 'text/plain' }).end('could not read the file')
    }
  }
}

function listen(server: Server, port: number, address: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, address, () => {
      server.off('error', reject)
      resolve((server.address() as AddressInfo).port)
    })
  })
}

function stop(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
}

// A client may resolve "localhost" to either loopback address, so both must be ours on one port.
async function listenLocalhost(handler: RequestListener, attempts = 5) {
  const ipv4 = createServer(handler)
  const port = await listen(ipv4, 0, '127.0.0.1')
  const ipv6 = createServer(handler)
  try {
    await listen(ipv6, port, '::1')
    return { port, servers: [ipv4, ipv6] }
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException
    if (code === 'EADDRNOTAVAIL' || code === 'EAFNOSUPPORT') return { port, servers: [ipv4] }
    await stop(ipv4)
    if (code === 'EADDRINUSE' && attempts > 1) return listenLocalhost(handler, attempts - 1)
    throw error
  }
}

/** Serves every fixture under `root` on two origins, on loopback addresses and free ports. */
export async function startFixtureServer(root = FIXTURES_ROOT): Promise<FixtureServer> {
  const origins: Origins = ['', '']
  const requested: string[] = []
  const handler = serve(await indexFiles(root), origins, requested)
  const first = createServer(handler)
  const firstPort = await listen(first, 0, '127.0.0.1')
  const second = await listenLocalhost(handler).catch(async (error: unknown) => {
    await stop(first)
    throw error
  })
  origins[0] = `http://127.0.0.1:${firstPort}`
  origins[1] = `http://localhost:${second.port}`

  let closed: Promise<unknown> | undefined
  return {
    origins,
    requestedPaths: () => [...requested],
    async close() {
      closed ??= Promise.all([first, ...second.servers].map(stop))
      await closed
    },
  }
}

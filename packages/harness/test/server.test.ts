import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fillOrigins, loadFixtures } from '../src/manifest.ts'
import { type FixtureServer, startFixtureServer } from '../src/server.ts'

async function withServer(
  run: (server: FixtureServer) => Promise<void>,
  root?: string,
): Promise<void> {
  const server = await startFixtureServer(root)
  try {
    await run(server)
  } finally {
    await server.close()
  }
}

// A temporary fixtures folder with a secret file beside it and a link inside it that points there.
async function withTree(run: (root: string, secret: string) => Promise<void>): Promise<void> {
  const base = await mkdtemp(join(tmpdir(), 'harness-'))
  try {
    const root = join(base, 'fixtures')
    const secret = join(base, 'secret.txt')
    await mkdir(join(root, 'one'), { recursive: true })
    await mkdir(join(root, 'two'))
    await writeFile(secret, 'outside-the-folder')
    await writeFile(join(root, 'one', 'page.html'), '{{ORIGIN_A}} {{ORIGIN_B}} {{ORIGIN_A}}')
    await writeFile(join(root, 'one', 'raw.bin'), '{{ORIGIN_A}}')
    await writeFile(join(root, 'two', 'page.html'), 'two')
    await symlink(secret, join(root, 'one', 'link.txt'))
    await symlink(base, join(root, 'linked'))
    await run(root, secret)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

// Sends the path as written; HTTP clients would resolve its dot segments first.
function rawGet(origin: string, path: string): Promise<string> {
  const { hostname, port } = new URL(origin)
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    const socket = connect(Number(port), hostname, () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: ${hostname}\r\nConnection: close\r\n\r\n`)
    })
    socket.on('data', (data) => chunks.push(data))
    socket.on('end', () => resolve(Buffer.concat(chunks).toString()))
    socket.on('error', reject)
  })
}

function reaches(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, host)
    const done = (reached: boolean) => {
      socket.destroy()
      resolve(reached)
    }
    socket.setTimeout(1000, () => done(false))
    socket.on('connect', () => done(true))
    socket.on('error', () => done(false))
  })
}

function bindsIPv6(): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer()
    probe.once('error', () => resolve(false))
    probe.listen(0, '::1', () => probe.close(() => resolve(true)))
  })
}

const status = (response: string): string => response.split(' ')[1] ?? ''

test('the two origins are 127.0.0.1 and localhost, on different ports', () =>
  withServer(async ({ origins: [first, second] }) => {
    assert.equal(new URL(first).hostname, '127.0.0.1')
    assert.equal(new URL(second).hostname, 'localhost')
    assert.notEqual(new URL(first).port, new URL(second).port)
  }))

test('nothing listens outside loopback', async (t) => {
  // A link-local IPv6 address needs a zone to be dialled, so it proves nothing here.
  const outside = Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((face) => !face.internal && !/^fe[89ab]/i.test(face.address))
  if (outside.length === 0) return t.skip('this machine has no external address')
  await withServer(async ({ origins }) => {
    for (const { address } of outside)
      for (const origin of origins)
        assert.equal(await reaches(address, Number(new URL(origin).port)), false, address)
  })
})

test('the second origin also answers on the IPv6 loopback address', async (t) => {
  if (!(await bindsIPv6())) return t.skip('this machine cannot listen on ::1')
  await withServer(async ({ origins: [, second] }) => {
    const { port } = new URL(second)
    assert.equal(await reaches('::1', Number(port)), true)
    const response = await fetch(`http://[::1]:${port}/text/page.html`)
    assert.equal(response.status, 200)
    assert.match(await response.text(), /Field notes on paper boats/)
  })
})

test('both origins serve every declared page and resource of every fixture', () =>
  withServer(async ({ origins }) => {
    const fixtures = await loadFixtures()
    assert.deepEqual(
      fixtures.map((fixture) => fixture.name),
      [
        'css-sources',
        'font',
        'font-clash',
        'font-modes',
        'font-shadow',
        'frames',
        'frames-same-origin',
        'image',
        'lazy',
        'shadow',
        'shadow-closed',
        'shadow-plain',
        'srcset',
        'state',
        'stylesheet',
        'text',
      ],
    )
    for (const { name, entry, routes } of fixtures) {
      const resources = Object.values(routes).flatMap((route) => route.resources)
      const paths = [
        `/${name}/${entry}`,
        ...resources.map((resource) => new URL(fillOrigins(resource, origins)).pathname),
      ]
      for (const origin of origins)
        for (const path of paths) {
          const response = await fetch(`${origin}${path}`)
          assert.equal(response.status, 200, `${origin}${path}`)
          const body = await response.text()
          if (response.headers.get('content-type')?.startsWith('text/'))
            assert.doesNotMatch(body, /\{\{ORIGIN/)
        }
    }
  }))

test('the nested frame crosses to the second origin and back', () =>
  withServer(async ({ origins: [first, second] }) => {
    const outer = await (await fetch(`${first}/frames/page.html`)).text()
    assert.ok(outer.includes(`src="${second}/frames/middle.html"`))
    const middle = await (await fetch(`${second}/frames/middle.html`)).text()
    assert.ok(middle.includes(`src="${first}/frames/inner.html"`))
  }))

test('a font may cross origins and an image carries no permission to', () =>
  withServer(async ({ origins: [, second] }) => {
    const font = await fetch(`${second}/font/boxes.ttf`)
    assert.equal(font.headers.get('content-type'), 'font/ttf')
    assert.equal(font.headers.get('access-control-allow-origin'), '*')
    const image = await fetch(`${second}/image/stripes.png`)
    assert.equal(image.headers.get('content-type'), 'image/png')
    assert.equal(image.headers.get('access-control-allow-origin'), null)
  }))

test('placeholders are replaced in text responses only', () =>
  withTree((root) =>
    withServer(async ({ origins: [first, second] }) => {
      const page = await fetch(`${second}/one/page.html?query=ignored`)
      assert.equal(await page.text(), `${first} ${second} ${first}`)
      const raw = await fetch(`${first}/one/raw.bin`)
      assert.equal(await raw.text(), '{{ORIGIN_A}}')
    }, root),
  ))

test('a path that climbs out of the fixture folder, plain or encoded, is not found', () =>
  withTree((root, secret) =>
    withServer(async ({ origins }) => {
      const paths = [
        '/../secret.txt',
        '/one/../../secret.txt',
        '/one/%2e%2e/%2e%2e/secret.txt',
        '/one/%2E%2E%2F%2E%2E%2Fsecret.txt',
        '/one/..%2f..%2fsecret.txt',
        '/one/..%5c..%5csecret.txt',
        '/one/%252e%252e/%252e%252e/secret.txt',
        '/%2e%2e/secret.txt',
        `/one/${secret}`,
        `/one/${encodeURIComponent(secret)}`,
        '/one/link.txt',
        '/linked/secret.txt',
        '/one/../two/page.html',
        '/one/%2e%2e/two/page.html',
        '/one/..%2ftwo/page.html',
        '/one/page.html%00',
        '/one/%zz',
      ]
      for (const origin of origins)
        for (const path of paths) {
          const response = await rawGet(origin, path)
          assert.equal(status(response), '404', path)
          assert.doesNotMatch(response, /outside-the-folder/, path)
        }
    }, root),
  ))

test('an unknown fixture or file is not found', () =>
  withServer(async ({ origins }) => {
    const paths = ['/', '/text', '/text/', '/nope/page.html', '/text/nope.html', '/TEXT/page.html']
    for (const origin of origins)
      for (const path of paths) assert.equal((await fetch(`${origin}${path}`)).status, 404, path)
  }))

test('a file removed while serving is an error, and the server carries on', () =>
  withTree((root) =>
    withServer(async ({ origins: [first] }) => {
      await rm(join(root, 'two', 'page.html'))
      assert.equal((await fetch(`${first}/two/page.html`)).status, 500)
      assert.equal((await fetch(`${first}/one/page.html`)).status, 200)
    }, root),
  ))

test('two runs at once each get their own ports', () =>
  withServer((one) =>
    withServer(async (two) => {
      const origins = [...one.origins, ...two.origins]
      assert.equal(new Set(origins.map((origin) => new URL(origin).port)).size, 4)
      for (const origin of origins)
        assert.equal((await fetch(`${origin}/text/page.html`)).status, 200)
      await one.close()
      assert.equal((await fetch(`${two.origins[0]}/text/page.html`)).status, 200)
    }),
  ))

test('closing frees both ports and may be repeated', async () => {
  const server = await startFixtureServer()
  await (await fetch(`${server.origins[0]}/text/page.html`)).text()
  await Promise.all([server.close(), server.close()])
  await server.close()
  for (const origin of server.origins) {
    const { hostname, port } = new URL(origin)
    assert.equal(await reaches(hostname, Number(port)), false, origin)
  }
})

test('every textual type has its origins filled in, and other files are served as stored', () =>
  withTree(async (root) => {
    for (const name of ['a.js', 'a.json', 'a.svg', 'a.txt'])
      await writeFile(join(root, 'one', name), '{{ORIGIN_A}}')
    await withServer(async ({ origins }) => {
      for (const name of ['a.js', 'a.json', 'a.svg', 'a.txt'])
        assert.equal(await (await fetch(`${origins[0]}/one/${name}`)).text(), origins[0], name)
      assert.equal(await (await fetch(`${origins[0]}/one/raw.bin`)).text(), '{{ORIGIN_A}}')
    }, root)
  }))

test('a file under /gated needs the gate cookie, and one under /cors can be read by any origin', () =>
  withServer(async ({ origins: [origin] }) => {
    const address = `${origin}/gated/image/quarters.png`
    assert.equal((await fetch(address)).status, 403)
    assert.equal((await fetch(address, { headers: { cookie: 'gate=shut' } })).status, 403)
    const opened = await fetch(address, { headers: { cookie: 'other=1; gate=open' } })
    assert.equal(opened.status, 200)
    assert.equal(opened.headers.get('content-type'), 'image/png')
    const shared = await fetch(`${origin}/cors/image/quarters.png`)
    assert.equal(shared.status, 200)
    assert.equal(shared.headers.get('access-control-allow-origin'), '*')
    assert.equal(
      (await fetch(`${origin}/image/quarters.png`)).headers.get('access-control-allow-origin'),
      null,
    )
    assert.equal(
      (await fetch(`${origin}/gated/image/missing.png`, { headers: { cookie: 'gate=open' } }))
        .status,
      404,
    )
  }))

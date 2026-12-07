import assert from 'node:assert/strict'
import { access, chmod, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { PackmeinError } from '@packmein/cdp'
import { fileSpool } from '../src/index.ts'

let root: string
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'packmein-spool-test-'))
})
after(async () => {
  await rm(root, { recursive: true, force: true })
})

async function readAll(chunks: AsyncIterable<Uint8Array>): Promise<number[][]> {
  const read: number[][] = []
  for await (const chunk of chunks) read.push([...chunk])
  return read
}

const refusesWith = (code: string) => (error: unknown) =>
  error instanceof PackmeinError && error.code === code

// The contract cases of core's memorySpool, copied because node may not import core.
test('chunks of one resource come back in index order, once per read', async () => {
  const spool = await fileSpool(root)
  await spool.write('a', 0, Uint8Array.of(1, 2))
  await spool.write('a', 1, Uint8Array.of(3))
  await spool.write('b', 0, Uint8Array.of(9))
  assert.deepEqual(await readAll(spool.read('a')), [[1, 2], [3]])
  assert.deepEqual(await readAll(spool.read('a')), [[1, 2], [3]])
  assert.deepEqual(await readAll(spool.read('b')), [[9]])
  await spool.release()
})

test('a chunk out of order is refused', async () => {
  const spool = await fileSpool(root)
  await assert.rejects(spool.write('a', 1, Uint8Array.of(1)), refusesWith('INVALID_INPUT'))
  await spool.write('a', 0, Uint8Array.of(1))
  await assert.rejects(spool.write('a', 0, Uint8Array.of(1)), refusesWith('INVALID_INPUT'))
  await spool.release()
})

test('discard drops one resource and release drops all', async () => {
  const spool = await fileSpool(root)
  await spool.write('a', 0, Uint8Array.of(1))
  await spool.write('b', 0, Uint8Array.of(2))
  await spool.discard('a')
  assert.deepEqual(await readAll(spool.read('a')), [])
  assert.deepEqual(await readAll(spool.read('b')), [[2]])
  await spool.release()
  assert.deepEqual(await readAll(spool.read('b')), [])
})

test('three chunks of different sizes come back with the same boundaries', async () => {
  const spool = await fileSpool(root)
  const chunks = [new Uint8Array(70_000).fill(1), Uint8Array.of(2), new Uint8Array(5).fill(3)]
  for (const [index, chunk] of chunks.entries()) await spool.write('a', index, chunk)
  const read = await readAll(spool.read('a'))
  assert.deepEqual(
    read.map((chunk) => chunk.length),
    [70_000, 1, 5],
  )
  assert.equal(read[0]?.[69_999], 1)
  await spool.release()
})

test('a handle that looks like a path is only a key', async () => {
  const spool = await fileSpool(root)
  await spool.write('../../escape', 0, Uint8Array.of(7))
  await spool.write('__proto__', 0, Uint8Array.of(8))
  assert.deepEqual(await readAll(spool.read('../../escape')), [[7]])
  assert.deepEqual(await readAll(spool.read('__proto__')), [[8]])
  await spool.release()
})

test('a write past maxBytes names the limit and leaves the spool usable', async () => {
  const spool = await fileSpool(root, { maxBytes: 10 })
  await spool.write('a', 0, new Uint8Array(6))
  await assert.rejects(
    spool.write('a', 1, new Uint8Array(5)),
    (error) => refusesWith('INVALID_INPUT')(error) && /limit of 10 bytes/.test(String(error)),
  )
  await spool.write('a', 1, new Uint8Array(4))
  assert.deepEqual(
    (await readAll(spool.read('a'))).map((c) => c.length),
    [6, 4],
  )
  await spool.release()
})

test('discard gives its bytes back to the bound', async () => {
  const spool = await fileSpool(root, { maxBytes: 10 })
  await spool.write('a', 0, new Uint8Array(10))
  await spool.discard('a')
  await spool.write('b', 0, new Uint8Array(10))
  await spool.release()
})

test('maxBytes that is not a whole number is refused', async () => {
  for (const maxBytes of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(fileSpool(root, { maxBytes }), refusesWith('INVALID_INPUT'))
  }
})

test('release removes the folder, twice and after an error', async () => {
  const before = await readdir(root)
  const spool = await fileSpool(root)
  await spool.write('a', 0, Uint8Array.of(1))
  await assert.rejects(spool.write('a', 5, Uint8Array.of(1)))
  await spool.release()
  await spool.release()
  assert.deepEqual(await readdir(root), before)
  await assert.rejects(spool.write('a', 0, Uint8Array.of(1)), refusesWith('INVALID_INPUT'))
})

test('concurrent releases wait for the same removal', async () => {
  const spool = await fileSpool(root)
  await spool.write('a', 0, Uint8Array.of(1))
  const before = await readdir(root)
  await Promise.all([spool.release(), spool.release()])
  assert.equal((await readdir(root)).length, before.length - 1)
})

test('the folder is private and so are its files', async () => {
  const spool = await fileSpool(root)
  await spool.write('a', 0, Uint8Array.of(1))
  const [name] = (await readdir(root)).filter((entry) => entry.startsWith('packmein-spool-'))
  assert.ok(name)
  const folder = join(root, name)
  assert.equal((await stat(folder)).mode & 0o777, 0o700)
  const [file] = await readdir(folder)
  assert.ok(file)
  assert.equal((await stat(join(folder, file))).mode & 0o777, 0o600)
  await spool.release()
  await assert.rejects(access(folder))
})

test('a missing root is an error and creates nothing', async () => {
  await assert.rejects(fileSpool(join(root, 'missing', 'deeper')))
  await assert.rejects(access(join(root, 'missing')))
})

test('release while a write is pending waits for it and leaves no folder', async () => {
  const before = await readdir(root)
  for (let round = 0; round < 20; round += 1) {
    const spool = await fileSpool(root)
    const pending = spool.write('a', 0, new Uint8Array(1000))
    await spool.release()
    await pending
  }
  assert.deepEqual(await readdir(root), before)
})

test("a discard while a write is pending takes the write's bytes back", async () => {
  const spool = await fileSpool(root, { maxBytes: 10 })
  const pending = spool.write('a', 0, new Uint8Array(10))
  await spool.discard('a')
  await pending
  await spool.write('b', 0, new Uint8Array(10))
  assert.deepEqual(await readAll(spool.read('a')), [])
  await spool.release()
})

test('two writes started together cannot pass maxBytes together', async () => {
  const spool = await fileSpool(root, { maxBytes: 10 })
  const results = await Promise.allSettled([
    spool.write('a', 0, new Uint8Array(6)),
    spool.write('b', 0, new Uint8Array(6)),
  ])
  assert.deepEqual(
    results.map((result) => result.status),
    ['fulfilled', 'rejected'],
  )
  await spool.release()
})

test('a handle that is a symbol is refused, not thrown as a TypeError', async () => {
  const spool = await fileSpool(root)
  await assert.rejects(
    spool.write(Symbol('x') as unknown as string, 1, Uint8Array.of(1)),
    refusesWith('INVALID_INPUT'),
  )
  await spool.release()
})

test('two chunks of one resource written together keep their order on disk', async () => {
  for (let round = 0; round < 10; round += 1) {
    const spool = await fileSpool(root)
    const big = new Uint8Array(4 * 1024 * 1024).fill(1)
    await Promise.all([spool.write('a', 0, big), spool.write('a', 1, Uint8Array.of(2, 2))])
    const read = await readAll(spool.read('a'))
    assert.deepEqual(
      read.map((chunk) => chunk.length),
      [big.length, 2],
    )
    assert.equal(read[0]?.[big.length - 1], 1)
    assert.deepEqual(read[1], [2, 2])
    await spool.release()
  }
})

test('a release that fails can be tried again, and the spool stays closed', async (context) => {
  if (process.getuid?.() === 0) return context.skip('root can remove what a mode forbids')
  const parent = await mkdtemp(join(root, 'locked-'))
  const spool = await fileSpool(parent)
  await spool.write('a', 0, Uint8Array.of(1))
  await chmod(parent, 0o500)
  try {
    await assert.rejects(spool.release(), refusesWith('INVALID_INPUT'))
    await assert.rejects(spool.write('b', 0, Uint8Array.of(1)), refusesWith('INVALID_INPUT'))
  } finally {
    await chmod(parent, 0o700)
  }
  await spool.release()
  assert.deepEqual(await readdir(parent), [])
})

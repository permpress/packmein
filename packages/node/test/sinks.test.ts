import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { after, before, test } from 'node:test'
import { PackmeinError } from '@packmein/cdp'
import { fileSink, streamSink } from '../src/index.ts'

let root: string
let folderNumber = 0
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'packmein-sink-test-'))
})
after(async () => {
  await rm(root, { recursive: true, force: true })
})

/** A folder of its own, so a leftover file of one test cannot hide in another. */
async function freshFolder(): Promise<string> {
  folderNumber += 1
  const folder = join(root, `case-${folderNumber}`)
  await mkdir(folder)
  return folder
}

const isInvalidInput = (error: unknown) =>
  error instanceof PackmeinError && error.code === 'INVALID_INPUT'

test('fileSink writes the file only when it is closed', async () => {
  const folder = await freshFolder()
  const path = join(folder, 'page.html')
  const sink = await fileSink(path)
  await sink.write(Buffer.from('hello '))
  await sink.write(Buffer.from('world'))
  await assert.rejects(access(path))
  await sink.close()
  assert.equal(await readFile(path, 'utf8'), 'hello world')
  assert.deepEqual(await readdir(folder), ['page.html'])
})

test('a sink that is never written leaves no file and no partial file', async () => {
  const folder = await freshFolder()
  const sink = await fileSink(join(folder, 'page.html'))
  await sink.discard()
  await sink.discard()
  assert.deepEqual(await readdir(folder), [])
})

test('discard after writes removes the partial file and keeps an older output', async () => {
  const folder = await freshFolder()
  const path = join(folder, 'page.html')
  await writeFile(path, 'old')
  const sink = await fileSink(path)
  await sink.write(Buffer.from('new'))
  assert.equal((await readdir(folder)).length, 2)
  await sink.discard()
  assert.deepEqual(await readdir(folder), ['page.html'])
  assert.equal(await readFile(path, 'utf8'), 'old')
  await assert.rejects(sink.write(Buffer.from('x')), isInvalidInput)
})

test('an existing file is replaced only on close', async () => {
  const folder = await freshFolder()
  const path = join(folder, 'page.html')
  await writeFile(path, 'old')
  const sink = await fileSink(path)
  await sink.write(Buffer.from('new'))
  assert.equal(await readFile(path, 'utf8'), 'old')
  await sink.close()
  assert.equal(await readFile(path, 'utf8'), 'new')
})

test('a path in a missing folder is refused and creates nothing', async () => {
  const folder = await freshFolder()
  await assert.rejects(fileSink(join(folder, 'missing', 'page.html')), isInvalidInput)
  assert.deepEqual(await readdir(folder), [])
})

test('a path that is a directory is refused', async () => {
  const folder = await freshFolder()
  await mkdir(join(folder, 'out'))
  await assert.rejects(fileSink(join(folder, 'out')), isInvalidInput)
  assert.deepEqual(await readdir(folder), ['out'])
})

test('a symbolic link at the path is replaced and its target is untouched', async () => {
  const folder = await freshFolder()
  const target = join(folder, 'target.txt')
  const path = join(folder, 'page.html')
  await writeFile(target, 'precious')
  await symlink(target, path)
  const sink = await fileSink(path)
  await sink.write(Buffer.from('new'))
  await sink.close()
  assert.equal(await readFile(path, 'utf8'), 'new')
  assert.equal(await readFile(target, 'utf8'), 'precious')
})

test('a folder that vanishes before the first write fails with the path and no page text', async () => {
  const folder = await freshFolder()
  const path = join(folder, 'page.html')
  const sink = await fileSink(path)
  await rm(folder, { recursive: true })
  await assert.rejects(
    sink.write(Buffer.from('secret page text')),
    (error) =>
      isInvalidInput(error) && String(error).includes(path) && !String(error).includes('secret'),
  )
})

test('a failed write removes the partial file', async () => {
  const folder = await freshFolder()
  const sink = await fileSink(join(folder, 'page.html'))
  await sink.write(Buffer.from('a'))
  // An object that is not bytes makes the file write throw.
  await assert.rejects(sink.write({ length: 1 } as unknown as Uint8Array), isInvalidInput)
  assert.deepEqual(await readdir(folder), [])
})

function collectingStream(options: { delayMs?: number } = {}): { stream: Writable; got: Buffer[] } {
  const got: Buffer[] = []
  const stream = new Writable({
    highWaterMark: 4,
    write(chunk: Buffer, _encoding, done) {
      got.push(chunk)
      setTimeout(done, options.delayMs ?? 0)
    },
  })
  return { stream, got }
}

test('streamSink passes bytes on in order', async () => {
  const { stream, got } = collectingStream()
  const sink = streamSink(stream)
  await sink.write(Buffer.from('ab'))
  await sink.write(Buffer.from('cd'))
  assert.equal(Buffer.concat(got).toString(), 'abcd')
})

test('streamSink waits for a slow reader, so one write is queued at a time', async () => {
  let deepest = 0
  const stream = new Writable({
    highWaterMark: 4,
    write(_chunk, _encoding, done) {
      deepest = Math.max(deepest, stream.writableLength)
      setTimeout(done, 2)
    },
  })
  const sink = streamSink(stream)
  for (let index = 0; index < 20; index += 1) await sink.write(Buffer.alloc(1024))
  assert.equal(deepest, 1024)
})

test('detach gives the stream its error handling back', async () => {
  const stream = new Writable({ write: (_chunk, _encoding, done) => done() })
  const before = stream.listenerCount('error')
  const sink = streamSink(stream)
  await sink.write(Buffer.from('x'))
  assert.equal(stream.listenerCount('error'), before + 1)
  sink.detach()
  assert.equal(stream.listenerCount('error'), before)
})

test('a symbolic link to a directory is replaced like any other link', async () => {
  const folder = await freshFolder()
  const path = join(folder, 'page.html')
  await mkdir(join(folder, 'elsewhere'))
  await symlink(join(folder, 'elsewhere'), path)
  const sink = await fileSink(path)
  await sink.write(Buffer.from('new'))
  await sink.close()
  assert.equal(await readFile(path, 'utf8'), 'new')
})

test('a write after close has begun is refused', async () => {
  const folder = await freshFolder()
  const path = join(folder, 'page.html')
  const sink = await fileSink(path)
  await sink.write(Buffer.from('abc'))
  const closing = sink.close()
  await assert.rejects(sink.write(Buffer.from('def')), isInvalidInput)
  await closing
  assert.equal(await readFile(path, 'utf8'), 'abc')
})

test('a write that throws at once leaves no listener on the stream', async () => {
  const stream = new Writable({ write: (_chunk, _encoding, done) => done() })
  const sink = streamSink(stream)
  const before = stream.listenerCount('close')
  await assert.rejects(sink.write(null as unknown as Uint8Array), isInvalidInput)
  assert.equal(stream.listenerCount('close'), before)
})

test('streamSink rejects after a closed pipe, with no unhandled error', async () => {
  const stream = new Writable({
    write(_chunk, _encoding, done) {
      done(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
    },
  })
  const sink = streamSink(stream)
  await assert.rejects(sink.write(Buffer.from('x')), /EPIPE/)
  await assert.rejects(sink.write(Buffer.from('y')), isInvalidInput)
  stream.destroy(new Error('late'))
  await new Promise((resolve) => setImmediate(resolve))
})

test('streamSink rejects when the stream is closed while a write waits', async () => {
  const stream = new Writable({ write() {} })
  const sink = streamSink(stream)
  const pending = sink.write(Buffer.from('x'))
  stream.destroy()
  await assert.rejects(pending, isInvalidInput)
})

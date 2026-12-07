// Tests of the size, time and memory that a saved file costs.
import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { compareSize, measured, readOutputSize } from '../src/cost.ts'
import { FIXTURES_ROOT } from '../src/manifest.ts'
import { watchIsolated } from '../src/open-offline.ts'
import { readLiveResources } from '../src/resources.ts'
import { startFixtureServer } from '../src/server.ts'
import { FIXTURE_SIZE_THRESHOLDS, failedScores } from '../src/thresholds.ts'
import { BROWSER_TEST, scratchPages } from './offline-helpers.ts'

const { write } = scratchPages()
const savedPath = (name: string) => join(FIXTURES_ROOT, name, 'saved.html')

test('the size budget is 1.6 times the unique resource bytes plus the markup', () => {
  // The budget is 1.6 * 1000 + 400 = 2000 bytes.
  const size = (outputBytes: number) => compareSize(1000, { outputBytes, markupBytes: 400 })
  assert.deepEqual(size(2000), { size: 1 })
  assert.deepEqual(size(2001), { size: 2000 / 2001 })
  assert.equal(failedScores(size(2001), FIXTURE_SIZE_THRESHOLDS).length, 1)
})

test('markup is the file without the bytes of its data addresses, in every written form', async () => {
  const addresses = [
    'src="data:image/png;base64,AAAAAAAAAAAAAAAA"',
    "src='data:image/png;base64,AAAA\nAAAA\nAAAA'",
    'style="background:url(data:image/png;base64,AAAAAAAAAAAA)"',
    'style="background:url(&quot;DATA:image/svg+xml,<svg xmlns=\'x\'/>&quot;)"',
    'href=data:text/plain,AAAAAAAAAAAA',
  ]
  const html = `<p>one</p>${addresses.map((address) => `<i ${address}>`).join('')}<p>metadata:AAAAAAAAAAAA</p>`
  const { outputBytes, markupBytes } = await readOutputSize(await write(html))
  assert.equal(outputBytes, html.length)
  assert.equal(
    markupBytes,
    '<p>one</p><i src="data:"><i src=\'data:\'><i style="background:url(data:)"><i style="background:url(&quot;data:)"><i href=data:><p>metadata:AAAAAAAAAAAA</p>'
      .length,
  )
})

test('the data: keyword of a content security policy is markup, not an address', async () => {
  const policy = `<meta http-equiv="content-security-policy" content="img-src data:; font-src data: https:; frame-src 'self' data:">`
  const { outputBytes, markupBytes } = await readOutputSize(await write(policy))
  assert.equal(markupBytes, outputBytes)
})

for (const name of ['image', 'font']) {
  test(`the saved file of "${name}" is within its size budget`, BROWSER_TEST, async () => {
    const server = await startFixtureServer()
    try {
      const live = await readLiveResources(`${server.origins[0]}/${name}/page.html`, server.origins)
      assert.ok(live.uniqueBytes > 0, `${name} loaded no resource bytes`)
      const scores = compareSize(live.uniqueBytes, await readOutputSize(savedPath(name)))
      assert.deepEqual(failedScores(scores, FIXTURE_SIZE_THRESHOLDS), [])
    } finally {
      await server.close()
    }
  })
}

test('a resource embedded twice goes past the size limit', BROWSER_TEST, async () => {
  const html = await readFile(savedPath('image'), 'utf8')
  const image = /<img [^>]*>/.exec(html)?.[0] ?? ''
  assert.notEqual(image, '')
  // The same image twice, as a careless writer might write it.
  const twice = html.replace(image, `${image}${image}`)
  const server = await startFixtureServer()
  try {
    const live = await readLiveResources(`${server.origins[0]}/image/page.html`, server.origins)
    const scores = compareSize(live.uniqueBytes, await readOutputSize(await write(twice)))
    assert.ok(failedScores(scores, FIXTURE_SIZE_THRESHOLDS).length > 0, `${scores.size}`)
  } finally {
    await server.close()
  }
})

test('memory that cannot be read is missing and not zero', async () => {
  const run = await measured('no-process-has-this', async () => 7, 'no-such-ps-command')
  assert.equal(run.result, 7)
  assert.equal(run.peakMemoryBytes, undefined)
  assert.ok(run.milliseconds >= 0)
})

test('a read that the work waits for sees the process list while the work is still running', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'packmein-late-ps-'))
  try {
    // A `ps` that takes its snapshot 1.5 s after it starts, as one does on a loaded machine: it
    // lists a process only if the browser, here a file, is still there by then.
    const alive = join(folder, 'browser-is-up')
    const latePs = join(folder, 'late-ps')
    await writeFile(
      latePs,
      [
        '#!/bin/sh',
        'sleep 1.5',
        `[ -e "${alive}" ] && echo "1234 chrome --user-data-dir=marker-of-this-run"`,
        'exit 0',
        '',
      ].join('\n'),
    )
    await chmod(latePs, 0o755)
    const run = await measured(
      'marker-of-this-run',
      async (readNow) => {
        await writeFile(alive, '')
        await readNow()
        await rm(alive)
      },
      latePs,
    )
    assert.equal(run.peakMemoryBytes, 1234 * 1024)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test('memory that no read could find says why', async () => {
  const run = await measured('no-process-has-this', async () => 7, 'no-such-ps-command')
  assert.equal(run.peakMemoryBytes, undefined)
  assert.ok(run.reads.tried > 0)
  assert.match(run.reads.problems.join('; '), /ps failed \(ENOENT\)/)
})

test('time and peak memory of opening each fixture are recorded', BROWSER_TEST, async (t) => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'packmein-cost-test-'))
  try {
    for (const name of ['text', 'frames', 'image', 'state']) {
      const url = pathToFileURL(savedPath(name)).href
      const open = () =>
        measured(
          tempRoot,
          (readNow) =>
            watchIsolated(url, { tempRoot, waitsForSilentConnections: false, beforeStop: readNow }),
          'ps',
        )
      const run = await open()
      assert.ok(run.milliseconds > 0)
      // The memory may be unreadable where `ps` differs; then it must say so and not read as zero.
      // Where `ps` is known to work, the memory must be read: a quiet failure would record nothing.
      if (process.platform === 'darwin' || process.platform === 'linux')
        assert.ok(
          (run.peakMemoryBytes ?? 0) > 1_000_000,
          `${name}: no memory was read in ${run.reads.tried} tries: ${run.reads.problems.join('; ')}`,
        )
      const megabytes =
        run.peakMemoryBytes === undefined
          ? 'missing'
          : `${Math.round(run.peakMemoryBytes / 1e6)} MB`
      t.diagnostic(`${name}: ${Math.round(run.milliseconds)} ms, peak ${megabytes}`)
    }
  } finally {
    await rm(tempRoot, { recursive: true, force: true })
  }
})

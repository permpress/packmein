import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PackmeinError, pack, type Report } from '../src/index.ts'
import { build, h, iframeOf } from './helpers.ts'
import {
  collectingSink,
  nodesItems,
  pageItems,
  pageOf,
  resourceItems,
  sampleBytes,
  setupFor,
} from './pack-helpers.ts'

const SECRETS = ['pw-secret', 'tok-secret', 'sig-secret', 'frag-secret', 'sess-secret']

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

async function packText(
  page: ReturnType<typeof pageOf>,
  overrides: Parameters<typeof setupFor>[1] = {},
  extraItems: Parameters<typeof pack>[0] extends Iterable<infer Item> | AsyncIterable<infer Item>
    ? Item[]
    : never = [],
): Promise<{ html: string; report: Report }> {
  const out = collectingSink()
  const report = await pack([...pageItems(page), ...extraItems], setupFor(out.sink, overrides))
  return { html: text(out.bytes()), report }
}

function assertNoSecret(...texts: string[]): void {
  for (const secret of SECRETS) {
    for (const found of texts)
      assert.ok(!found.includes(secret), `${secret} in ${found.slice(0, 200)}`)
  }
}

test('credentials and tokens in the report address, final address and a resource address are gone', async () => {
  const { report } = await packText(
    pageOf(h('img', { src: { resource: 'a' } })),
    {
      url: 'https://user:pw-secret@example.com/p?token=tok-secret&a=1',
      finalUrl: 'https://example.com/q?x=1&X-Amz-Signature=sig-secret#access_token=frag-secret',
    },
    resourceItems('a', sampleBytes(20), undefined, {
      url: 'https://example.com/i.png;jsessionid=sess-secret?sig=sig-secret',
    }),
  )
  assert.equal(report.url, 'https://example.com/p?a=1')
  assert.equal(report.finalUrl, 'https://example.com/q?x=1')
  assert.equal(report.resources[0]?.url, 'https://example.com/i.png')
  assert.equal(report.status, 'complete')
  assert.deepEqual(
    report.losses.map((loss) => loss.code),
    ['address-cleaned'],
  )
  assert.equal(
    report.losses[0]?.detail,
    'userinfo (1), token (1), x-amz-signature (1), access_token (1), jsessionid (1), sig (1)',
  )
  assertNoSecret(JSON.stringify(report))
})

test('a clean address adds no loss and is reported as given', async () => {
  const { report } = await packText(pageOf('x'), { url: 'https://example.com/?a=1#top' })
  assert.equal(report.url, 'https://example.com/?a=1#top')
  assert.deepEqual(report.losses, [])
})

test('a report address that is not an address is left out', async () => {
  const { report } = await packText(pageOf('x'), {
    url: 'not an address',
    finalUrl: '/relative?token=x',
  })
  assert.ok(!('url' in report))
  assert.ok(!('finalUrl' in report))
})

test('a report address that is no string is refused', async () => {
  await assert.rejects(
    packText(pageOf('x'), { url: 42 as unknown as string }),
    (error: unknown) => error instanceof PackmeinError && error.code === 'INVALID_INPUT',
  )
})

test('the kept link of a page whose base carries a password has no password', async () => {
  const { html, report } = await packText(
    pageOf(
      h('a', { href: 'https://user:pw-secret@host.test/x?token=tok-secret&ok=1' }, 'link'),
      h('a', { href: 'https://host.test/y#access_token=frag-secret' }, 'other'),
      h('a', { href: 'mailto:a@example.com?subject=Hi' }, 'mail'),
      h('area', { href: 'https://host.test/z;jsessionid=sess-secret' }),
    ),
  )
  assert.ok(html.includes('href="https://host.test/x?ok=1"'))
  assert.ok(html.includes('href="https://host.test/y"'))
  assert.ok(html.includes('href="mailto:a@example.com?subject=Hi"'))
  assert.ok(html.includes('href="https://host.test/z"'))
  assertNoSecret(html, JSON.stringify(report))
  assert.equal(report.status, 'complete')
  const cleaned = report.losses.filter((loss) => loss.code === 'address-cleaned')
  assert.equal(cleaned.length, 1)
  assert.equal(cleaned[0]?.detail, 'userinfo (1), token (1), access_token (1), jsessionid (1)')
})

test('removals in links and in the report are counted in one loss', async () => {
  const { report } = await packText(pageOf(h('a', { href: 'https://h.test/?token=a' }, 'x')), {
    url: 'https://h.test/?token=b',
  })
  assert.deepEqual(report.losses, [{ code: 'address-cleaned', detail: 'token (2)' }])
})

test('tokenParameters adds names for links and for the report, by name only', async () => {
  const { html, report } = await packText(
    pageOf(h('a', { href: 'https://h.test/?code=tok-secret&state=keep&key=sig-secret' }, 'x')),
    { url: 'https://h.test/?KEY=sig-secret', tokenParameters: ['code', 'KEY'] },
  )
  assert.ok(html.includes('href="https://h.test/?state=keep"'))
  assert.equal(report.url, 'https://h.test/')
  assert.deepEqual(report.losses, [{ code: 'address-cleaned', detail: 'code (1), key (2)' }])
})

test('without tokenParameters, code, key and state stay', async () => {
  const { html } = await packText(
    pageOf(h('a', { href: 'https://h.test/?code=1&state=2&key=3' }, 'x')),
  )
  assert.ok(html.includes('href="https://h.test/?code=1&amp;state=2&amp;key=3"'))
})

test('bad tokenParameters are refused before anything is written', async () => {
  for (const names of [
    [1],
    [''],
    Array.from({ length: 1000 }, (_, index) => `n${index}`),
    'code',
  ]) {
    const out = collectingSink()
    await assert.rejects(
      pack(pageItems(pageOf('x')), setupFor(out.sink, { tokenParameters: names as never })),
      (error: unknown) =>
        error instanceof PackmeinError &&
        error.code === 'INVALID_INPUT' &&
        error.message.includes('tokenParameters'),
    )
    assert.equal(out.writes.length, 0)
  }
})

test('a resource that failed does not repeat its token in the loss detail', async () => {
  const { report } = await packText(
    pageOf(h('img', { src: { resource: 'https://h.test/i.png?token=tok-secret' } })),
    {},
    [
      {
        kind: 'resource',
        handle: 'https://h.test/i.png?token=tok-secret',
        url: 'https://h.test/i.png?token=tok-secret',
        status: 'failed',
      },
    ],
  )
  assertNoSecret(JSON.stringify(report))
  assert.equal(report.resources[0]?.url, 'https://h.test/i.png')
})

test('a bare fragment link that is a token is kept as a plain hash, and a route fragment goes whole', async () => {
  const { html, report } = await packText(
    pageOf(
      h('a', { href: '#access_token=tok-secret' }, 'a'),
      h('a', { href: 'https://h.test/#/cb?access_token=frag-secret' }, 'b'),
      h('a', { href: '#section' }, 'c'),
    ),
  )
  assert.ok(html.includes('href="#"'))
  assert.ok(html.includes('href="https://h.test/"'))
  assert.ok(html.includes('href="#section"'))
  assertNoSecret(html, JSON.stringify(report))
})

test('relative and protocol-relative resource addresses and handles are cleaned in the report', async () => {
  for (const address of ['/x?token=tok-secret', '//user:pw-secret@h.test/x?token=tok-secret']) {
    const { report } = await packText(pageOf(h('img', { src: { resource: address } })), {}, [
      { kind: 'resource', handle: address, url: address, status: 'failed' },
    ])
    assertNoSecret(JSON.stringify(report))
    assert.equal(report.resources.length, 1)
  }
})

test('a url that is no string is refused before anything is written', async () => {
  const out = collectingSink()
  await assert.rejects(
    pack(pageItems(pageOf('x')), setupFor(out.sink, { finalUrl: 7 as unknown as string })),
    (error: unknown) => error instanceof PackmeinError && error.code === 'INVALID_INPUT',
  )
  assert.equal(out.writes.length, 0)
})

test('a link in a child frame is cleaned too', async () => {
  const { html } = await packText(pageOf(iframeOf(1)), {}, [
    {
      kind: 'frame',
      frame: 1,
      url: 'https://user:pw-secret@h.test/f?token=tok-secret',
      compatMode: 'standards',
    },
    ...nodesItems(build(pageOf(h('a', { href: 'https://h.test/?token=tok-secret' }, 'x'))), 1),
  ])
  assertNoSecret(html)
  assert.ok(html.includes('https://h.test/'))
})

test('the loss for a cleaned report address comes after the serializer losses', async () => {
  const { report } = await packText(pageOf(h('a', { href: '#x', onclick: 'f()' }, 'x')), {
    url: 'https://user:pw-secret@h.test/',
  })
  assert.deepEqual(
    report.losses.map((loss) => loss.code),
    ['attribute-dropped-by-policy', 'address-cleaned'],
  )
})

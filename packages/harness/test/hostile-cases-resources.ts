// The cases of E4 and E8 that go through the whole packer: the two bypass inputs as page content,
// page text that forges a token, resources with odd labels, and the head and frames of a page.
import type { CaptureItem } from '@packmein/core'
import { documentOf, el, frameOf, type Piece, records, resourceItems } from './hostile-build.ts'
import { type HostileCase, IMG, PWN } from './hostile-cases.ts'

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const IMAGE_BYTES = Uint8Array.from([...PNG_SIGNATURE, 1, 2, 3, 4, 5])
/** Bytes that the packer takes for a PNG, whatever follows the signature. */
const afterSignature = (rest: ArrayLike<number>): Uint8Array =>
  Uint8Array.from([...PNG_SIGNATURE, ...Array.from(rest)])
const A300 = 'A'.repeat(300)
const BYPASS_1 = `<a=;base64,${A300}/onmouseover=x()>hi`
const BYPASS_2 = `<a=;base64,${A300}/onclick=x()>hi</a=><p><b title=";base64,${A300}">1</p>2`

const bypass = (name: string, body: (Piece | string)[], escapes: 1 | 2 = 1): HostileCase => ({
  topic: 'E4 bypass inputs as page content',
  name,
  items: () => records(documentOf(body)),
  expect: 'released',
  by: 'escaping',
  absent: [/<a=/],
  // Inside a frame the text is escaped twice: once for the frame's document, once for `srcdoc`.
  present: [escapes === 1 ? '&lt;a=;base64,' : '&amp;lt;a=;base64,'],
})

export const BYPASSES: HostileCase[] = [
  bypass('e4-bypass-1-in-title', [el('p', { title: BYPASS_1 }, 'x')]),
  bypass('e4-bypass-2-as-text', [BYPASS_2]),
  bypass('e4-bypass-1-in-frame-text', [frameOf(documentOf([el('p', {}, BYPASS_1)]))], 2),
  bypass('e4-bypass-2-in-iframe-title', [frameOf(documentOf(['x']), { title: BYPASS_2 })]),
]

/** The nonce is fixed, so a page that knows it can write the prefix of a token. */
const FIXED_NONCE = { randomHex: () => 'ab'.repeat(16) }
const FORGED = `pm${'ab'.repeat(16)}00000000`
const HEAD = FORGED.slice(0, 6)
const TAIL = FORGED.slice(6)

const forged = (
  name: string,
  body: (Piece | string)[],
  how: Pick<HostileCase, 'expect' | 'by'> & Partial<HostileCase>,
): HostileCase => ({
  topic: 'forged tokens',
  name,
  items: () => records(documentOf(body)),
  ...how,
})

const joined = (body: (Piece | string)[]) =>
  forged('', body, {
    expect: 'rejected',
    by: 'token-check',
    options: FIXED_NONCE,
    message: /token prefix/,
  })

const SPLIT_CASES: [string, (Piece | string)[]][] = [
  ['two text operations', [el('p', {}, HEAD, TAIL)]],
  ['a dropped script element', [el('p', {}, HEAD, el('script', {}, 'x'), TAIL)]],
  ['a dropped foreign element', [el('p', {}, HEAD, el('svg', {}, 'y'), TAIL)]],
  ['a title with a child element', [el('title', {}, HEAD, el('b', {}, 'x'), TAIL)]],
]

export const FORGERIES: HostileCase[] = [
  forged('forged-default-prefix-in-text', [el('p', {}, 'pmtoken00000000 and pmtoken00000001')], {
    expect: 'released',
    by: 'escaping',
    present: ['pmtoken00000000'],
  }),
  forged('forged-default-prefix-in-attribute', [el('p', { title: 'pmtoken00000000' }, 'x')], {
    expect: 'released',
    by: 'escaping',
    present: ['title="pmtoken00000000"'],
  }),
  forged(
    'forged-prefix-and-extensions',
    [el('p', {}, 'pmtoken pmtokenx pmtokenxx pmtoken00000000')],
    {
      expect: 'released',
      by: 'escaping',
    },
  ),
  forged('forged-2000-letter-extension', [el('p', {}, `pmtoken${'x'.repeat(2000)}`)], {
    expect: 'released',
    by: 'escaping',
  }),
  ...SPLIT_CASES.map(([how, body]) => ({
    ...joined(body),
    name: `forged-split-prefix-by-${how.replaceAll(' ', '-')}`,
  })),
  {
    ...joined([frameOf(documentOf([el('p', {}, HEAD, el('script', {}, 'x'), TAIL)]))]),
    name: 'forged-split-prefix-in-a-child-frame',
  },
  forged(
    'forged-split-prefix-by-a-kept-element',
    [el('p', {}, HEAD, el('b', { onclick: PWN }), TAIL)],
    {
      expect: 'released',
      by: 'escaping',
      options: FIXED_NONCE,
      losses: ['attribute-dropped-by-policy'],
    },
  ),
  forged('forged-split-prefix-by-nul', [el('p', {}, `${HEAD}\0${TAIL}`)], {
    expect: 'released',
    by: 'escaping',
    losses: ['control-character-replaced'],
    options: FIXED_NONCE,
    present: [HEAD],
  }),
  forged(
    'forged-split-prefix-with-a-random-nonce',
    [el('p', {}, HEAD, el('script', {}, 'x'), TAIL)],
    {
      expect: 'released',
      // The random nonce protects it; the dropped script is incidental.
      by: 'serializer',
      losses: ['element-dropped-by-policy'],
    },
  ),
  {
    topic: 'forged tokens',
    name: 'forged-guess-in-the-alt-of-an-image',
    items: () => [
      ...records(documentOf([el('img', { alt: 'pmtoken00000000', src: { resource: 'r1' } })])),
      ...resourceItems('r1', 'image/png', IMAGE_BYTES),
    ],
    expect: 'released',
    by: 'escaping',
    present: ['alt="pmtoken00000000"'],
  },
]

const REMOTE = 'http://hostile.invalid'
const SVG_BYTES = new TextEncoder().encode(
  `<svg xmlns="http://www.w3.org/2000/svg" onload="fetch('${REMOTE}/s')"><script>fetch("${REMOTE}/s2")</script><image href="${REMOTE}/i"/></svg>`,
)
const HTML_BYTES = new TextEncoder().encode(
  `<html><body onload="fetch('${REMOTE}/h')"><script>fetch("${REMOTE}/h2")</script><img src="${REMOTE}/hi"></body></html>`,
)

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']
const PLAYABLE_TYPES = ['audio/mpeg', 'audio/ogg', 'audio/wav', 'video/mp4', 'video/webm']

/** One element per allowed type and slot: each resource holds markup, and each use is one resource. */
function everySlot(bytesOf: (type: string) => Uint8Array, label: string): CaptureItem[] {
  const resources: CaptureItem[] = []
  const elements: Piece[] = []
  const use = (type: string, element: string, attribute: string): void => {
    const handle = `${label}-${resources.length}`
    resources.push(...resourceItems(handle, type, bytesOf(type)))
    elements.push(el(element, { [attribute]: { resource: handle } }))
  }
  for (const type of IMAGE_TYPES) {
    use(type, 'img', 'src')
    use(type, 'video', 'poster')
  }
  for (const type of PLAYABLE_TYPES) {
    for (const element of ['video', 'audio', 'source']) use(type, element, 'src')
  }
  return [...records(documentOf(elements)), ...resources]
}

const WRONG_LABELS = [
  'image/svg+xml',
  'text/html',
  'application/xhtml+xml',
  'text/xml',
  'image/png;base64,AAAA"onerror="x()',
  'image/png,<svg onload=x()>',
  'IMAGE/PNG',
  'image/png ',
  '',
  'text/javascript',
  'application/pdf',
  'font/woff2',
]

const labelled = (types: string[], bytes: Uint8Array = SVG_BYTES): CaptureItem[] => [
  ...records(documentOf(types.map((_, index) => el('img', { src: { resource: `w${index}` } })))),
  ...types.flatMap((type, index) => resourceItems(`w${index}`, type, bytes)),
]

/** Resources used where the serializer writes no resource: the loss says why, the file holds no data address. */
const NOT_SLOTS: [string, string][] = [
  ['iframe', 'src'],
  ['a', 'href'],
  ['object', 'data'],
  ['img', 'srcset'],
  ['img', 'style'],
]

const PAGE_ADDRESSES: [string, string, string][] = [
  ['a', 'href', 'data:text/html,<script>fetch("http://hostile.invalid/")</script>'],
  [
    'a',
    'href',
    'data:text/html;base64,PHNjcmlwdD5mZXRjaCgiaHR0cDovL3JlbW90ZS5pbnZhbGlkLyIpPC9zY3JpcHQ+',
  ],
  ['iframe', 'src', 'data:text/html,<script>fetch("http://hostile.invalid/")</script>'],
  ['img', 'src', 'data:image/svg+xml;utf8,<svg onload="fetch(`http://hostile.invalid/`)">'],
  ['img', 'src', `${REMOTE}/x.png`],
  ['video', 'poster', 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9eD4='],
  ['object', 'data', 'data:text/html,<script>x()</script>'],
  ['embed', 'src', 'data:text/html,<script>x()</script>'],
  ['form', 'action', 'data:text/html,<script>x()</script>'],
  ['input', 'src', 'data:image/svg+xml,<svg onload=x()>'],
  ['link', 'href', 'data:text/css,*{background:url(http://hostile.invalid/)}'],
  ['div', 'style', 'background:url(data:image/svg+xml,<svg onload=x()>)'],
  ['img', 'srcset', `data:image/png;base64,AAAA 1x, ${REMOTE}/y.png 2x`],
  ['div', 'srcdoc', `<script>fetch("${REMOTE}/")</script>`],
]

const NASTY = [
  '"',
  "'",
  '-->',
  '*/',
  ']]>',
  '</style>',
  '</iframe>',
  '</template>',
  '</script>',
  '</textarea>',
  IMG,
  '&quot;',
  '&#34;',
  '\0',
  '\r\n',
  '\ufeff',
]

const deepFrame = (levels: number): Piece =>
  levels === 0
    ? documentOf([el('img', { src: { resource: 'r1' } }), el('p', {}, 'leaf')])
    : documentOf([el('p', {}, `level ${levels}`), frameOf(deepFrame(levels - 1))])

/** A page whose innermost frame is `levels` frames below the top and holds an image. */
export const imageBelow = (levels: number): CaptureItem[] => withImage(deepFrame(levels))

const withImage = (page: Piece): CaptureItem[] => [
  ...records(page),
  ...resourceItems('r1', 'image/png', IMAGE_BYTES),
]

const base64Of = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

const resourceCase = (
  name: string,
  items: () => CaptureItem[],
  rest: Partial<HostileCase>,
): HostileCase => ({
  topic: 'resources',
  name,
  items,
  expect: 'released',
  by: 'serializer',
  ...rest,
})

const ascii = (text: string): number[] => Array.from(text, (character) => character.charCodeAt(0))
const SIZE = [0x24, 0, 0, 0]
/** How a file of each allowed type starts, as the packer's sniffer reads it. */
const SIGNATURES: Record<string, number[]> = {
  'image/png': PNG_SIGNATURE,
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/gif': ascii('GIF89a'),
  'image/webp': [...ascii('RIFF'), ...SIZE, ...ascii('WEBP')],
  'image/avif': [...SIZE, ...ascii('ftypavif')],
  'audio/mpeg': ascii('ID3'),
  'audio/ogg': ascii('OggS'),
  'audio/wav': [...ascii('RIFF'), ...SIZE, ...ascii('WAVE')],
  'video/mp4': [...SIZE, ...ascii('ftypisom')],
  'video/webm': [0x1a, 0x45, 0xdf, 0xa3],
}
const polyglot = (markup: Uint8Array) => (type: string) =>
  Uint8Array.from([...(SIGNATURES[type] ?? []), ...markup])

export const RESOURCES: HostileCase[] = [
  // Markup behind a real signature is a file of that type to the packer, so it reaches every slot
  // of its family and Chrome judges what it does there.
  ...[
    ['svg', SVG_BYTES],
    ['html', HTML_BYTES],
  ].map(([label, markup]) =>
    resourceCase(
      `${label as string}-bytes-behind-a-signature-under-every-allowed-type-and-slot`,
      () => everySlot(polyglot(markup as Uint8Array), `${label as string}-signed`),
      {
        by: 'escaping',
        present: ['data:image/png;base64,', 'data:audio/ogg;base64,', 'data:video/webm;base64,'],
      },
    ),
  ),
  ...[
    ['svg', SVG_BYTES],
    ['html', HTML_BYTES],
  ].map(([label, bytes]) =>
    resourceCase(
      `${label as string}-bytes-under-every-allowed-type-and-slot`,
      () => everySlot(() => bytes as Uint8Array, label as string),
      {
        // The packer finds the type from the bytes: markup has none, whatever the label says.
        losses: ['media-type-refused'],
        absent: [/data:[a-z]+\/[a-z]/],
      },
    ),
  ),
  resourceCase('markup-bytes-under-wrong-media-type-labels-on-img', () => labelled(WRONG_LABELS), {
    losses: ['media-type-refused'],
    absent: [/data:[a-z]+\/[a-z]/, /onerror/, /<svg/],
  }),
  // The bytes decide, so a lying label opens no slot and shuts none: all twelve are image/png.
  resourceCase(
    'image-bytes-under-wrong-media-type-labels-on-img',
    () => labelled(WRONG_LABELS, IMAGE_BYTES),
    {
      by: 'escaping',
      present: [`data:image/png;base64,${base64Of(IMAGE_BYTES)}`],
      absent: [/data:image\/svg/, /data:text/, /data:application/, /data:font/, /onerror/, /<svg/],
    },
  ),
  resourceCase(
    'resources-on-slots-that-are-not-allowed',
    () => [
      ...records(
        documentOf(
          NOT_SLOTS.map(([tag, attribute], index) =>
            el(tag, { [attribute]: { resource: `n${index}` } }),
          ),
        ),
      ),
      ...NOT_SLOTS.flatMap((_, index) => resourceItems(`n${index}`, 'image/png', IMAGE_BYTES)),
    ],
    { absent: [/data:[a-z]+\/[a-z]/], losses: ['reference-dropped'] },
  ),
  resourceCase(
    'resource-that-failed',
    () => [
      ...records(documentOf([el('img', { src: { resource: 'f1' } })])),
      { kind: 'resource', handle: 'f1', url: `${REMOTE}/f`, status: 'failed' },
    ],
    { absent: [/data:[a-z]+\/[a-z]/, /hostile\.invalid/], losses: ['resource-unreadable'] },
  ),
  resourceCase(
    'data-and-remote-addresses-written-by-the-page',
    () =>
      records(
        documentOf(
          PAGE_ADDRESSES.map(([tag, attribute, value]) => el(tag, { [attribute]: value })),
        ),
      ),
    {
      losses: ['reference-dropped'],
      absent: [
        // The one data address that may stay is the rewriter's neutral value, written for the style row.
        /data:(?!image\/png;base64,iVBORw0KGgo=)[a-z]+\/[a-z]/,
        /hostile\.invalid/,
        /javascript:/,
        /<script/,
        /<object/,
        /<embed/,
        /<link/,
      ],
    },
  ),
  resourceCase(
    'hostile-strings-around-images',
    () => [
      ...records(
        documentOf([
          ...NASTY.map((text) => el('p', { title: text }, text)),
          el('img', { src: { resource: 'r1' }, alt: 'x' }),
        ]),
      ),
      ...resourceItems('r1', 'image/png', IMAGE_BYTES),
    ],
    {
      by: 'escaping',
      losses: ['control-character-replaced'],
      absent: [/<script/, /<img src="http/],
    },
  ),
  resourceCase(
    'image-bytes-that-cover-all-base64-symbols',
    () => [
      ...records(documentOf([el('img', { src: { resource: 'r1' } })])),
      ...resourceItems(
        'r1',
        'image/png',
        afterSignature(Array.from({ length: 4096 }, (_, i) => (i * 7 + (i >> 3)) & 255)),
      ),
    ],
    { by: 'escaping' },
  ),
  resourceCase(
    'image-bytes-that-spell-an-event-handler',
    () => [
      ...records(documentOf([el('img', { src: { resource: 'r1' } })])),
      ...resourceItems(
        'r1',
        'image/png',
        afterSignature(Buffer.from('\0\0/onerror=x()//onload=x()/ onclick=a b="', 'latin1')),
      ),
    ],
    { by: 'escaping' },
  ),
  ...[3, 7].map((depth) =>
    resourceCase(`image-in-a-frame-${depth}-deep`, () => withImage(deepFrame(depth)), {
      by: 'escaping',
      present: ['data:image/png;base64,iVBO'],
    }),
  ),
]

const headCase = (name: string, page: Piece, rest: Partial<HostileCase>): HostileCase =>
  resourceCase(name, () => records(page), { topic: 'page head and body', ...rest })

export const PAGE_HEADS: HostileCase[] = [
  headCase(
    'head-charset-refresh-base-link',
    documentOf(
      ['x'],
      [
        el('meta', { charset: 'iso-2022-jp' }),
        el('meta', { 'http-equiv': 'refresh', content: `0;url=${REMOTE}/` }),
        el('base', { href: `${REMOTE}/` }),
        el('link', { rel: 'stylesheet', href: `${REMOTE}/x.css` }),
        el('title', {}, 't'),
      ],
    ),
    {
      losses: ['element-dropped-by-policy'],
      absent: [/iso-2022-jp/, /refresh/, /<base/, /<link/, /hostile\.invalid/],
    },
  ),
  headCase(
    'lang-of-200-characters',
    { ...documentOf(['x']), attributes: [{ name: 'lang', value: 'x'.repeat(200) }] },
    {
      losses: ['attribute-dropped-by-policy'],
      absent: [/lang="x{200}/],
    },
  ),
  headCase(
    'body-handler-and-style-attributes',
    {
      ...documentOf(['x']),
      children: [
        el('head'),
        el('body', { onload: PWN, style: `background:url(${REMOTE}/)`, class: 'a' }, 'x'),
      ],
    },
    {
      // The style stays, with its remote address neutralized.
      losses: ['attribute-dropped-by-policy', 'reference-dropped'],
      absent: [/onload/, /hostile\.invalid/],
    },
  ),
  headCase(
    'root-handlers',
    { ...documentOf(['x']), attributes: [{ name: 'onclick', value: PWN }] },
    {
      losses: ['attribute-dropped-by-policy'],
      absent: [/onclick/],
    },
  ),
]

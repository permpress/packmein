// E2's style, link and element-name cases. A style row hands the packer a `style` element and the
// stylesheet record that a route reads from it. Its hostile text goes through the rewriter, the
// serializer and the verifier's CSS check, and each row names the layer that stops it.
import type { CaptureItem, CssSegment, StylesheetRecord } from '@packmein/core'
import { documentOf, el, foreign, type Piece, records, withShadow } from './hostile-build.ts'
import { type HostileCase, IMG, PWN } from './hostile-cases.ts'

const REMOTE = 'http://hostile.invalid'
const NO_STYLE = [/<style/, / style=/, /url\(/, /@import/, /<img/, /<script/, /hostile\.invalid/]
const NO_MARKUP_OF_THE_PAGE = [/<img/, /<script/]

/** The first child of the body is node 4: `html` is 1, `head` 2 and `body` 3. */
const FIRST_IN_BODY = 4

function sheet(owner: number | undefined, ...segments: CssSegment[]): StylesheetRecord {
  const record: StylesheetRecord = { kind: 'stylesheet', frame: 0, scope: 0, segments }
  if (owner !== undefined) record.owner = owner
  return record
}

/** The row of a `style` attribute: no sheet, so the serializer drops it (the inline-style todo owns it). */
const attributeCase = (name: string, body: (Piece | string)[]): HostileCase => ({
  topic: 'style',
  name,
  items: (): CaptureItem[] => records(documentOf(body)),
  expect: 'released',
  by: 'serializer',
  losses: ['style-dropped'],
  absent: NO_STYLE,
})

/**
 * Style elements that each hold the page's own text, as a page has them, with the record of each:
 * a sheet of the one text, owned by its element. The element's own text is never written.
 */
function sheetsOf(...texts: CssSegment[][]): { body: Piece[]; sheets: StylesheetRecord[] } {
  const body = texts.map((_, at) => el('style', {}, `/* page text ${at} */`))
  // Each element is followed by its one text node, so owners count by two.
  const sheets = texts.map((segments, at) => sheet(FIRST_IN_BODY + 2 * at, ...segments))
  return { body, sheets }
}

const styleCase = (
  name: string,
  texts: CssSegment[][],
  expected: Partial<HostileCase>,
): HostileCase => {
  const { body, sheets } = sheetsOf(...texts)
  return {
    topic: 'style',
    name,
    items: (): CaptureItem[] => records(documentOf(body), ...sheets),
    expect: 'released',
    by: 'escaping',
    losses: [],
    absent: NO_MARKUP_OF_THE_PAGE,
    ...expected,
  }
}

const REMOTE_CSS = [
  `@\\69mport "${REMOTE}/imp"; @import url(${REMOTE}/imp2); div{background-image:image-set("${REMOTE}/set" 1x)}`,
  `p{--u:url( '${REMOTE}/var' )} b{background:URL(${REMOTE}/up)} i{--s:"${REMOTE}/vs"}`,
  `i{background-image:image-set(var(--s) 1x)} @font-face{font-family:f;src:url("${REMOTE}/f")}`,
  `body{font-family:f;cursor:url(${REMOTE}/c),auto}`,
].join('\n')

/** What the neutral text must not name: every address of `REMOTE_CSS` that is not a string. */
const REMOTE_ADDRESSES = /hostile\.invalid\/(imp2?|set|var|up|f|c)\b/

const ESCAPED = ['\\3c']

export const STYLES: HostileCase[] = [
  styleCase('style-close-img', [[`a::after{content:"</style>${IMG}"}`]], { present: ESCAPED }),
  styleCase('style-close-split', [['a{}</sty', `le>${IMG}`]], { present: ESCAPED }),
  styleCase('style-close-case', [[`/* </STYLE\t>${IMG} */`], [`</StYlE/>${IMG}`]], {
    present: ESCAPED,
  }),
  styleCase('style-close-escaped', [[`a{content:"\\</style>${IMG}"}`]], { present: ESCAPED }),
  styleCase('style-comment-script', [[`<!--<script>*/</style><script>${PWN}</script>`]], {
    present: ESCAPED,
  }),
  {
    ...styleCase('css-adopted-sheet', [], {
      by: 'rewriter',
      losses: ['reference-dropped'],
      absent: [...NO_MARKUP_OF_THE_PAGE, /hostile\.invalid\/a/],
    }),
    items: (): CaptureItem[] =>
      records(
        documentOf(['x']),
        sheet(undefined, `body::after{content:"</style>${IMG}"} body{background:url(${REMOTE}/a)}`),
      ),
  },
  styleCase('css-remote-in-owned-sheet', [[REMOTE_CSS]], {
    by: 'rewriter',
    losses: ['style-dropped', 'reference-dropped'],
    absent: [REMOTE_ADDRESSES, /@import/],
  }),
  attributeCase('css-remote-in-a-style-attribute', [
    el('div', { style: `background:u\\72l(${REMOTE}/e)` }, 'x'),
  ]),
  {
    topic: 'style',
    name: 'css-media-that-breaks-out',
    items: (): CaptureItem[] =>
      records(documentOf([el('style'), 'x']), {
        ...sheet(FIRST_IN_BODY, 'a{}'),
        media: 'x" onload="y',
      }),
    expect: 'released',
    by: 'serializer',
    losses: ['style-dropped'],
    absent: [/onload/, /<style/],
  },
]

const LOSS_OF: Record<string, string[]> = {
  'script-urls': ['reference-dropped'],
  // `object` and `embed` are content; `ping` is policy.
  'remote-elements': ['reference-dropped', 'element-dropped', 'attribute-dropped-by-policy'],
  // A page's own `srcdoc` is policy, so it no longer reports an address.
  'iframe-srcdoc-from-the-page': ['attribute-dropped-by-policy'],
  'prefixed-and-odd-element-names': ['element-dropped'],
  frameset: ['element-dropped'],
  'head-hazards-in-the-body': ['element-dropped-by-policy'],
  'shadow-root-with-a-stylesheet': ['reference-dropped'],
}

const link = (
  name: string,
  element: Piece,
  absent: RegExp[],
  sheets: StylesheetRecord[] = [],
): HostileCase => ({
  topic: 'other E2 cases',
  name,
  items: () => records(documentOf([element]), ...sheets),
  expect: 'released',
  by: sheets.length > 0 ? 'rewriter' : 'serializer',
  losses: LOSS_OF[name] ?? ['element-dropped'],
  absent: [/hostile\.invalid/, /javascript:/i, ...absent],
})

const JS = `javascript:${PWN}`

export const OTHERS: HostileCase[] = [
  link(
    'script-urls',
    el(
      'div',
      {},
      el('a', { href: `JaVaScRiPt:${PWN}` }, '1'),
      el('a', { href: `\x01 java\nscr\tipt:${PWN}` }, '2'),
      el('area', { href: JS }),
      el('a', { href: `data:text/html,<script>${PWN}</script>` }, '3'),
      el('iframe', { src: JS }),
      foreign('math', 'math', {}, foreign('math', 'mi', { href: JS }, 'x')),
    ),
    [/data:text/, /<script/],
  ),
  link(
    'remote-elements',
    el(
      'div',
      {},
      el('img', { src: `${REMOTE}/1`, srcset: `${REMOTE}/2 2x` }),
      el('video', { poster: `${REMOTE}/3`, src: `${REMOTE}/4` }),
      el('picture', {}, el('source', { srcset: `${REMOTE}/5` }), el('img')),
      el('input', { type: 'image', src: `${REMOTE}/6` }),
      el('table', { background: `${REMOTE}/7` }),
      el('object', { data: `${REMOTE}/8` }),
      el('embed', { src: `${REMOTE}/9` }),
      el('audio', {}, el('track', { src: `${REMOTE}/10`, default: '' })),
      el('form', { action: JS }, el('button', { formaction: JS }, 'go')),
      el('a', { href: '#x', ping: `${REMOTE}/ping` }, 'p'),
      el('img', { src: '//127.0.0.1:1/x' }),
      el('img', { src: 'relative.png' }),
    ),
    [/<object/, /<embed/, /ping=/, /127\.0\.0\.1/, /relative\.png/],
  ),
  link(
    'iframe-srcdoc-from-the-page',
    el('iframe', { srcdoc: `</iframe><script>${PWN}</script>${IMG}` }),
    [/<script/, /<img/],
  ),
  link(
    'prefixed-and-odd-element-names',
    el(
      'div',
      {},
      el('a:script'),
      el('x:img', { onerror: PWN }),
      el('A'),
      el('a<script', { onload: PWN }),
      el('x='),
    ),
    [/<a:script/, /x:img/, /<script/],
  ),
  {
    // The serializer writes the children of a void element; a parser cannot read them back.
    topic: 'other E2 cases',
    name: 'void-elements-with-children',
    items: () =>
      records(
        documentOf([
          el(
            'div',
            {},
            el('img', {}, el('script', {}, PWN)),
            el('br', {}, IMG),
            el('input', {}, el('div')),
          ),
        ]),
      ),
    expect: 'rejected',
    by: 'verifier',
    reason: 'mismatch',
  },
  link('frameset', el('frameset', { onload: PWN }, el('frame', { src: `${REMOTE}/fr` })), [
    /frameset/,
    /<frame/,
    /onload/,
  ]),
  link(
    'head-hazards-in-the-body',
    el(
      'div',
      {},
      el('meta', { 'http-equiv': 'refresh', content: `0;url=${REMOTE}/ref` }),
      el('link', { rel: 'preconnect', href: REMOTE }),
      el('base', { href: `${REMOTE}/base/` }),
      el('script', { type: 'importmap' }, '{}'),
    ),
    [/refresh/, /<link/, /<base/, /importmap/],
  ),
  link(
    'shadow-root-with-a-stylesheet',
    withShadow(el('div'), 'open', el('style', {}, 'page text'), 'x'),
    [/hostile\.invalid/],
    // `html` 1, `head` 2, `body` 3, `div` 4, its shadow root 5 and the `style` inside it 6.
    [{ ...sheet(6, `:host{background:url(${REMOTE}/adopt)}`), scope: 5 }],
  ),
]

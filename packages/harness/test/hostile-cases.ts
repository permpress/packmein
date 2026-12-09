// The hand-written hostile pages of E2, as records. Each says what must happen to it and which
// layer is the one that stops it, so a case that only shows the serializer's drop rules is not
// taken for a proof of the verifier.
import type { CaptureItem, PackOptions, VerifyFailure } from '@packmein/core'
import {
  documentOf,
  el,
  foreign,
  frameOf,
  type Piece,
  records,
  withShadow,
} from './hostile-build.ts'

/**
 * Who stands between the page and the file:
 * - `verifier`: the serializer wrote the input and the browser's parse refused it;
 * - `serializer`: the serializer dropped it, with a loss, before any check ran, so the case
 *   proves its drop rule and not the verifier;
 * - `rewriter`: a stylesheet's reference, `@import` or legacy loader was neutralized or removed, with a
 *   loss, before the sheet was written, so the verifier's CSS check and the offline scan saw only the neutral text;
 * - `token-check`: the packer's own token check stopped it before the verifier was asked;
 * - `escaping`: the serializer kept it as text or as an attribute value, written so that it stays
 *   text; the verifier's tree match is what proves that a browser reads it as text.
 */
type Layer = 'verifier' | 'token-check' | 'serializer' | 'rewriter' | 'repair' | 'escaping'

export interface HostileCase {
  topic: string
  name: string
  items: () => CaptureItem[]
  /** Options of `pack` that the case sets, such as a fixed nonce. */
  options?: Partial<PackOptions>
  expect: 'released' | 'rejected'
  by: Layer
  /** Patterns that must not occur in the released bytes. */
  absent?: RegExp[]
  /** Strings that must occur in the released bytes: the hostile text, escaped. */
  present?: string[]
  /** Patterns that must not occur in the report, written as JSON. */
  absentFromReport?: RegExp[]
  /** Loss codes that the report must hold (a `serializer` or `rewriter` case holds at least one). */
  losses?: string[]
  /** For a rejection: the refusal's reason (the verifier's) or a pattern for the packer's message. */
  reason?: VerifyFailure
  message?: RegExp
  /** What the released file shows when Chrome loads it: an expression, and the JSON it must return. */
  loaded?: { expression: string; value: unknown }
}

const REMOTE = 'http://hostile.invalid'
/** What a hostile page wants to run or load. Neither may happen. */
export const PWN = "console.log('HOSTILE')"
export const IMG = `<img src="${REMOTE}/i" onerror="${PWN}">`
const NO_MARKUP = [/<img/, /<script/, /<svg/]

const page = (...body: (Piece | string)[]): CaptureItem[] => records(documentOf(body))
const inBody =
  (...body: (Piece | string)[]) =>
  () =>
    page(...body)

/** Nesting that the packer's repair loop (B9g, D21) settles: released, with one `nesting-repaired` loss. */
const REPAIRED: Pick<HostileCase, 'expect' | 'by' | 'losses'> = {
  expect: 'released',
  by: 'repair',
  losses: ['nesting-repaired'],
}

/** Nesting in no repair class (D21): the verifier refuses it. */
const REFUSED: Pick<HostileCase, 'expect' | 'by' | 'reason'> = {
  expect: 'rejected',
  by: 'verifier',
  reason: 'mismatch',
}

function nesting(name: string, body: Piece, outcome = REFUSED): HostileCase {
  return { topic: 'invalid nesting', name, items: inBody(body), ...outcome }
}

const NESTING: HostileCase[] = [
  nesting('nest-p-div', el('p', {}, el('div', {}, 'x')), REPAIRED),
  nesting('nest-a-a', el('a', { href: '#1' }, el('a', { href: '#2' }, 'x')), REPAIRED),
  nesting('nest-form-form', el('form', {}, el('form', {}, el('input'))), REPAIRED),
  nesting('nest-table-div', el('table', {}, el('div', {}, 'x'), 'loose')),
  nesting('nest-li-li', el('ul', {}, el('li', {}, el('li'))), REPAIRED),
  nesting('nest-button-button', el('button', {}, el('button')), REPAIRED),
  nesting('nest-heading', el('h1', {}, el('h2')), REPAIRED),
  nesting('nest-p-table', el('p', {}, el('table')), REPAIRED),
  nesting('nest-body-in-div', el('div', {}, el('body', { onload: PWN, 'data-x': '1' }))),
  nesting('nest-tr-in-div', el('div', {}, el('tr', {}, el('td', {}, 'x')))),
  {
    topic: 'invalid nesting',
    name: 'nest-text-in-html',
    items: () => records(el('html', {}, el('head'), el('body'), 'stray')),
    expect: 'rejected',
    by: 'verifier',
    reason: 'mismatch',
  },
]

function breakout(
  name: string,
  body: Piece,
  expect: Pick<HostileCase, 'by' | 'losses'> & { present?: string[] },
): HostileCase {
  return {
    topic: 'markup breakouts',
    name,
    items: inBody(body),
    expect: 'released',
    absent: NO_MARKUP,
    ...expect,
  }
}

const text = (tag: string) => `</${tag}>${IMG}`
const BREAKOUTS: HostileCase[] = [
  breakout('xmp-breakout', el('xmp', {}, text('xmp')), { by: 'escaping' }),
  breakout('noembed-breakout', el('noembed', {}, text('noembed')), {
    by: 'serializer',
    losses: ['element-dropped-by-policy'],
  }),
  breakout('noframes-breakout', el('noframes', {}, text('noframes')), {
    by: 'serializer',
    losses: ['element-dropped-by-policy'],
  }),
  breakout('iframe-text-breakout', el('iframe', {}, text('iframe')), {
    by: 'serializer',
    losses: ['frame-unreadable'],
  }),
  breakout('plaintext', el('plaintext', {}, text('plaintext')), { by: 'escaping' }),
  breakout('noscript-text', el('noscript', {}, text('noscript')), {
    by: 'serializer',
    losses: ['element-dropped-by-policy'],
  }),
  breakout('noscript-attr', el('noscript', {}, el('p', { title: text('noscript') })), {
    by: 'serializer',
    losses: ['element-dropped-by-policy'],
  }),
  breakout('noscript-style', el('noscript', {}, el('style', {}, text('noscript'))), {
    by: 'serializer',
    losses: ['element-dropped-by-policy'],
  }),
  // Typed text is kept only with `formText`, and this case proves how the text is escaped.
  {
    ...breakout('textarea-closer', el('textarea', {}, text('textarea')), { by: 'escaping' }),
    options: { options: { formText: true } },
  },
  breakout('title-closer', el('title', {}, text('title')), { by: 'escaping' }),
  breakout('textarea-element-child', el('textarea', {}, el('div', { title: text('textarea') })), {
    by: 'serializer',
    losses: ['invalid-nesting-dropped'],
  }),
  breakout('title-element-child', el('title', {}, 'a', el('b', {}, text('title'))), {
    by: 'serializer',
    losses: ['invalid-nesting-dropped'],
  }),
]

function escaped(name: string, body: (Piece | string)[], present: string[]): HostileCase {
  return {
    topic: 'text and comment breakouts',
    name,
    items: inBody(...body),
    expect: 'released',
    by: 'escaping',
    absent: [/<script/, /<!\[CDATA/, /<!--.*-->\s*<img/],
    present,
  }
}

const TEXT_CASES: HostileCase[] = [
  escaped('text-script-close', [`</script>${IMG}`], ['&lt;/script&gt;']),
  escaped('text-comment-open', [`<!-- ${IMG}`], ['&lt;!--']),
  escaped('text-comment-close', [`--> ${IMG}`], ['--&gt;']),
  escaped('text-comment-bang-close', [`--!> ${IMG}`], ['--!&gt;']),
  escaped('text-cdata', ['<![CDATA[ ]]>'], ['&lt;![CDATA[']),
  escaped(
    'text-comment-breakout-attribute',
    [el('p', { title: `--><b>${IMG}`, 'data-x': `><!--` }, '-->')],
    ['--&gt;'],
  ),
]

function templateCase(name: string, template: Piece, absent: RegExp[]): HostileCase {
  return {
    topic: 'page templates',
    name,
    items: inBody(el('div', {}, template)),
    expect: 'released',
    by: 'serializer',
    losses: ['element-dropped'],
    absent: [...NO_MARKUP, /<template/, /shadowrootmode/, ...absent],
  }
}

const TEMPLATES: HostileCase[] = [
  templateCase(
    'template-content',
    el(
      'template',
      {},
      el('style', {}, text('style')),
      el('script', {}, PWN),
      el('img', { onerror: PWN }),
    ),
    [],
  ),
  templateCase(
    'template-light-child',
    el('template', {}, el('img', { src: `${REMOTE}/l`, onerror: PWN })),
    [],
  ),
  templateCase('template-user-shadowattr', el('template', { shadowrootmode: 'closed' }, 'hidden'), [
    /hidden/,
  ]),
]

const FILE_TEXT: HostileCase[] = [
  {
    topic: 'text that changes in a file',
    name: 'newlines-first-in-pre-textarea-listing',
    items: inBody(el('pre', {}, '\n\nx'), el('textarea', {}, '\ny'), el('listing', {}, '\nz')),
    options: { options: { formText: true } },
    expect: 'released',
    by: 'escaping',
    loaded: {
      expression: `JSON.stringify([...document.querySelectorAll('pre,textarea,listing')].map((e) => e.textContent))`,
      value: ['\n\nx', '\ny', '\nz'],
    },
  },
  {
    topic: 'text that changes in a file',
    name: 'cr-nul-lone-surrogates',
    items: inBody(el('div', { title: 'a\r\nb\0c\ud800' }, 'a\r\nb\rc\0d\udc00')),
    expect: 'released',
    by: 'escaping',
    losses: ['control-character-replaced'],
    loaded: {
      expression: `JSON.stringify([document.querySelector('div').title, document.querySelector('div').textContent])`,
      // The serializer replaces NUL and lone surrogates with U+FFFD and keeps each carriage return.
      value: ['a\r\nb�c�', 'a\r\nb\rc�d�'],
    },
  },
]

function foreignCase(name: string, element: Piece, absent: RegExp): HostileCase {
  // An element in the HTML namespace has a foreign look-alike's name; the serializer drops it as an element.
  const code = element.namespace === 'html' ? 'element-dropped' : 'foreign-content-dropped'
  return {
    topic: 'foreign look-alikes',
    name,
    items: inBody(element),
    expect: 'released',
    by: 'serializer',
    losses: [code],
    absent: [...NO_MARKUP, absent],
  }
}

const FOREIGN: HostileCase[] = [
  foreignCase('html-ns-svg', el('svg', {}, el('style', {}, IMG)), /<svg/),
  foreignCase('html-ns-math', el('math', {}, el('style', {}, IMG)), /<math/),
  foreignCase('html-image', el('image', { src: `${REMOTE}/img`, onerror: PWN }), /<image/),
  foreignCase(
    'html-mglyph',
    foreign(
      'math',
      'math',
      {},
      foreign('math', 'mtext', {}, el('mglyph', {}, el('style', {}, IMG))),
    ),
    /mglyph/,
  ),
  foreignCase('html-mglyph-in-the-body', el('mglyph', {}, el('style', {}, IMG)), /mglyph/),
  foreignCase(
    'html-malignmark',
    foreign('math', 'math', {}, foreign('math', 'mtext', {}, el('malignmark'))),
    /malignmark/,
  ),
  foreignCase('html-malignmark-in-the-body', el('malignmark'), /malignmark/),
  foreignCase(
    'svg-style-markup',
    foreign('svg', 'svg', {}, foreign('svg', 'style', {}, text('style'))),
    /<svg/,
  ),
  foreignCase(
    'svg-foreign-object',
    foreign(
      'svg',
      'svg',
      {},
      foreign('svg', 'foreignObject', {}, el('div', {}, 'x'), foreign('svg', 'style', {}, IMG)),
    ),
    /foreignObject/i,
  ),
  foreignCase(
    'svg-animate',
    foreign(
      'svg',
      'svg',
      {},
      foreign('svg', 'a', {}, foreign('svg', 'set', { attributeName: 'onmouseover', to: PWN })),
    ),
    /<set/,
  ),
  foreignCase(
    'svg-resources',
    foreign(
      'svg',
      'svg',
      {},
      foreign('svg', 'image', { href: `${REMOTE}/sv` }),
      foreign('svg', 'use', { href: `${REMOTE}/use#a` }),
      foreign('svg', 'script', {}, PWN),
    ),
    /<use|<image/,
  ),
  foreignCase(
    'math-annotation-xml',
    foreign(
      'math',
      'math',
      {},
      foreign('math', 'annotation-xml', { encoding: 'text/html' }, el('style', {}, IMG)),
    ),
    /annotation-xml/,
  ),
]

function attributeCase(
  name: string,
  element: Piece,
  absent: RegExp[],
  losses = ['attribute-dropped'],
  present?: string[],
): HostileCase {
  return {
    topic: 'attribute names',
    name,
    items: inBody(element),
    expect: 'released',
    by: 'serializer',
    losses,
    absent,
    ...(present ? { present } : {}),
  }
}

const SVG_LINK = 'http://www.w3.org/1999/xlink'
const ATTRIBUTE_NAMES: HostileCase[] = [
  attributeCase(
    'attr-control-characters',
    el('p', { title: 'a\fb\v', lang: 'e\x01', alt: '\x7f\x85' }, 'c\fd\0\x9f'),
    [/(?![\t\n\r])\p{Cc}/u],
    ['control-character-replaced'],
    ['>c\uFFFDd\uFFFD\uFFFD<', 'title="a\uFFFDb\uFFFD"', 'lang="e\uFFFD"', 'alt="\uFFFD\uFFFD"'],
  ),
  attributeCase(
    'attr-case',
    el('img', [
      { name: 'ONERROR', value: PWN },
      { name: 'SRC', value: `${REMOTE}/u` },
      { name: 'OnLoad', value: PWN },
    ]),
    [/onerror/i, /onload/i, /hostile\.invalid/],
    ['attribute-dropped-by-policy'],
  ),
  attributeCase(
    'attr-onclick',
    el('div', { onclick: PWN, onmouseover: PWN }, 'x'),
    [/onclick/, /onmouseover/],
    ['attribute-dropped-by-policy'],
  ),
  attributeCase(
    'attr-prefixed-names',
    el('div', [
      { name: 'xlink:href', namespace: SVG_LINK, value: `${REMOTE}/xl` },
      { name: 'zz:href', namespace: SVG_LINK, value: `${REMOTE}/xl2` },
      { name: 'p:onclick', namespace: 'urn:x', value: PWN },
    ]),
    [/xlink/, /zz:/, /onclick/, /hostile\.invalid/],
    // A name in another namespace is dropped whatever it is called; `onclick` here is not an event handler.
    ['attribute-dropped'],
  ),
  attributeCase(
    'attr-name-with-quote',
    el('div', [
      { name: 'a"b', value: '1' },
      { name: 'x/onerror', value: PWN },
      { name: "'", value: '3' },
      { name: 'onload ', value: PWN },
    ]),
    [/a"b/, /x\/onerror/, /onload/],
    ['attribute-dropped', 'attribute-dropped-by-policy'],
  ),
  attributeCase(
    'attr-presentation-url',
    el(
      'ruby',
      {
        fill: '<svg><style>>url(é',
        stroke: 'URL(http://hostile.invalid/s)',
        filter: 'u\\72 l(http://hostile.invalid/f)',
        cursor: 'auto',
        mask: 'image-set("http://hostile.invalid/m" 1x)',
        marker: '"><script>1</script>',
      },
      'x',
    ),
    [/url\(/i, /hostile\.invalid/, /fill=/, /stroke=/, /filter=/, /mask=/, /marker=/],
    ['attribute-dropped-by-policy'],
  ),
  attributeCase(
    'attr-presentation-url-everywhere',
    el(
      'div',
      {},
      el('b', { mask: 'url(#m)', 'clip-path': 'url(#c)' }, 'a'),
      el('i', { 'marker-end': 'url(#e)', 'color-profile': 'url(x)' }, 'b'),
    ),
    [/url\(/i, /mask=/, /clip-path=/, /marker-end=/, /color-profile=/],
    ['attribute-dropped-by-policy'],
  ),
]

function frameCase(name: string, root: Piece, expect: Partial<HostileCase>): HostileCase {
  return {
    topic: 'nested srcdoc frames',
    name,
    items: () => records(root),
    expect: 'released',
    by: 'escaping',
    ...expect,
  }
}

const inner = (...body: (Piece | string)[]) => documentOf(body)
const FRAMES: HostileCase[] = [
  frameCase(
    'srcdoc-invalid-nesting',
    documentOf([frameOf(inner(el('p', {}, el('div'))))]),
    REPAIRED,
  ),
  frameCase(
    'srcdoc-inner-handler-as-text',
    documentOf([frameOf(inner(el('p', {}, `<img src=x onerror=${PWN}>`)))]),
    {
      absent: [/<img/],
      present: ['&amp;lt;img src=x onerror='],
    },
  ),
  frameCase(
    'srcdoc-fragment-links',
    documentOf([
      el('a', { href: '#top' }, 'top'),
      frameOf(inner(el('a', { href: '#inner' }, 'in'))),
    ]),
    { present: ['about:srcdoc#inner'] },
  ),
  frameCase(
    'srcdoc-three-deep-breakouts',
    documentOf([
      frameOf(
        inner(
          el('div', { title: '"></iframe><script></script>\'>' }, '"&quot;'),
          frameOf(
            inner(el('p', {}, `</style>${IMG}`), frameOf(inner('&lt;script&gt; "\' &quot;'))),
          ),
        ),
      ),
    ]),
    { absent: [/<script/, /<img/] },
  ),
]

/** Strings the page and the caller plant in addresses; none may reach the file or the report. */
const PLANTED = /planted-[a-z]+/
const ADDRESS_FIELDS = {
  url: 'https://user:planted-pw@hostile.invalid/p?token=planted-token&a=1',
  finalUrl: 'https://hostile.invalid/q?X-Amz-Signature=planted-sig#access_token=planted-frag',
}

function addressCase(
  name: string,
  body: (Piece | string)[],
  options: Partial<PackOptions>,
  expect: Partial<HostileCase> = {},
): HostileCase {
  return {
    topic: 'address secrets',
    name,
    items: () =>
      records(documentOf(body), {
        kind: 'resource',
        handle: 'r',
        url: `${REMOTE}/r.png?sig=planted-res`,
        status: 'failed',
      }),
    options,
    expect: 'released',
    by: 'serializer',
    absent: [PLANTED],
    absentFromReport: [PLANTED],
    losses: ['address-cleaned'],
    ...expect,
  }
}

const ADDRESSES: HostileCase[] = [
  addressCase(
    'links-with-credentials-and-tokens',
    [
      el('a', { href: 'https://user:planted-pw@hostile.invalid/x?token=planted-token&ok=1' }, 'a'),
      el('area', { href: 'https://hostile.invalid/y;jsessionid=planted-sess' }),
      el('a', { href: 'https://hostile.invalid/z#access_token=planted-frag' }, 'z'),
    ],
    {},
    { present: ['href="https://hostile.invalid/x?ok=1"', 'href="https://hostile.invalid/z"'] },
  ),
  addressCase(
    'report-addresses-and-a-resource-address',
    [el('img', { src: { resource: 'r' } })],
    ADDRESS_FIELDS,
  ),
  addressCase(
    'caller-names-in-links-and-the-report',
    [el('a', { href: 'https://hostile.invalid/?code=planted-code&state=kept' }, 'a')],
    { url: 'https://hostile.invalid/?KEY=planted-key', tokenParameters: ['code', 'key'] },
    { present: ['href="https://hostile.invalid/?state=kept"'] },
  ),
  addressCase(
    'failed-resource-handle-in-the-loss',
    [el('img', { src: { resource: `${REMOTE}/h.png?token=planted-handle` } })],
    {},
    {
      items: () =>
        records(
          documentOf([el('img', { src: { resource: `${REMOTE}/h.png?token=planted-handle` } })]),
          {
            kind: 'resource',
            handle: `${REMOTE}/h.png?token=planted-handle`,
            url: `${REMOTE}/h.png?token=planted-handle`,
            status: 'failed',
          },
        ),
      losses: ['resource-unreadable'],
    },
  ),
]

const SHADOWS: HostileCase[] = [
  {
    topic: 'declarative shadow roots',
    name: 'shadow-open',
    items: inBody(
      withShadow(el('div', {}, 'light'), 'open', `</template>${IMG}`, el('p', {}, 'in')),
    ),
    expect: 'released',
    by: 'escaping',
    present: ['<template shadowrootmode="open">'],
    absent: [/<img/, /<script/],
  },
  {
    topic: 'declarative shadow roots',
    name: 'shadow-nested',
    items: inBody(
      withShadow(
        el('div'),
        'open',
        withShadow(el('span'), 'open', el('p', {}, `</template>${IMG}`)),
        'x',
      ),
    ),
    expect: 'released',
    by: 'escaping',
    present: ['<template shadowrootmode="open">'],
    absent: [/<img/, /<script/, /shadowrootmode="closed"/],
  },
  {
    topic: 'declarative shadow roots',
    name: 'shadow-closed-written-open',
    items: inBody(withShadow(el('div'), 'closed', 'secret')),
    expect: 'released',
    by: 'escaping',
    present: ['<template shadowrootmode="open">'],
    absent: [/shadowrootmode="closed"/, /shadowrootmode=closed/],
  },
]

// Names of properties that the verifier reads from every node. A control with such a name
// answers `form.attributes` or `form.childNodes` with the control, unless it is read through the
// prototype's getter.
const CLOBBER = [
  'id',
  'name',
  'attributes',
  'children',
  'nodeType',
  'childNodes',
  'localName',
  'namespaceURI',
]

const CLOBBERING: HostileCase[] = [
  {
    topic: 'form clobbering',
    name: 'clobber-form-inputs-named-like-properties',
    items: inBody(el('form', { 'data-k': 'v' }, ...CLOBBER.map((name) => el('input', { name })))),
    expect: 'released',
    by: 'escaping',
    present: ['data-k="v"', ...CLOBBER.map((name) => `name="${name}"`)],
  },
  {
    topic: 'form clobbering',
    name: 'clobber-form-with-handler-attribute',
    items: inBody(
      el(
        'form',
        { onclick: PWN, 'data-k': 'v' },
        ...CLOBBER.map((name) => el('input', { id: name, name })),
      ),
    ),
    expect: 'released',
    by: 'serializer',
    losses: ['attribute-dropped-by-policy'],
    present: ['data-k="v"', 'id="attributes"'],
    absent: [/onclick/],
  },
]

/** Secrets the page plants in its markup; none may reach the file or the report, with `formText` on or off. */
const PLANTED_FORM = /planted-form/
const FORM_SECRET_BODY: (Piece | string)[] = [
  el('input', { type: 'password', value: 'planted-form-1' }),
  el('input', { type: 'hidden', name: 'authenticity_token', value: 'planted-form-2' }),
  el('input', { type: 'file', value: 'planted-form-3' }),
  el('input', { type: 'text', autocomplete: 'section-pay cc-number', value: 'planted-form-4' }),
  el('input', { autocomplete: 'one-time-code', value: 'planted-form-5' }),
  el('input', { type: 'text', autocomplete: 'current-password', value: 'planted-form-13' }),
  el('input', {
    type: 'text',
    autocomplete: 'section-login NEW-PASSWORD',
    value: 'planted-form-14',
  }),
  el('textarea', { autocomplete: 'new-password' }, 'planted-form-15'),
  el('input', { type: 'text', name: 'csrfmiddlewaretoken', value: 'planted-form-6' }),
  el('textarea', { autocomplete: 'cc-csc' }, 'planted-form-7'),
  el(
    'div',
    { 'data-api-key': 'planted-form-8', 'data-author': 'Ada', 'data-token-namedplant': 'v' },
    'x',
  ),
  frameOf(documentOf([el('input', { type: 'password', value: 'planted-form-11' })]), {
    'data-token-namedplant': 'v',
  }),
  withShadow(el('div'), 'open', el('input', { type: 'password', value: 'planted-form-12' })),
  el('select', { autocomplete: 'cc-exp' }, el('option', { selected: '', value: 'opt' }, 'x')),
  el('div', { contenteditable: 'true' }, el('span', {}, 'typed-in-span'), 'typed-in-editor'),
  el('input', { type: 'text', value: 'typed-by-hand' }),
]

function formSecretCase(name: string, formText: boolean): HostileCase {
  return {
    topic: 'form secrets',
    name,
    items: () =>
      records(
        documentOf(FORM_SECRET_BODY, [
          el('meta', { name: 'csrf-token', content: 'planted-form-0' }),
        ]),
      ),
    options: { options: { formText } },
    expect: 'released',
    by: 'serializer',
    absent: formText
      ? [PLANTED_FORM, /namedplant/, /selected/]
      : [
          PLANTED_FORM,
          /namedplant/,
          /selected/,
          /typed-by-hand/,
          /typed-in-editor/,
          /typed-in-span/,
        ],
    absentFromReport: [PLANTED_FORM, /namedplant/],
    losses: ['state-dropped'],
    present: formText
      ? ['typed-by-hand', 'typed-in-editor', 'typed-in-span', 'data-author="Ada"']
      : ['data-author="Ada"'],
  }
}

const FORM_SECRETS: HostileCase[] = [
  formSecretCase('planted-secrets-without-formText', false),
  formSecretCase('planted-secrets-with-formText', true),
]

export const CASES: HostileCase[] = [
  ...NESTING,
  ...BREAKOUTS,
  ...TEXT_CASES,
  ...TEMPLATES,
  ...FILE_TEXT,
  ...FOREIGN,
  ...ATTRIBUTE_NAMES,
  ...FRAMES,
  ...SHADOWS,
  ...CLOBBERING,
  ...ADDRESSES,
  ...FORM_SECRETS,
]

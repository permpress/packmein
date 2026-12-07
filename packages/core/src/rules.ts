// The lists the serializer applies. Each says why it exists and which row of the E2 serializer
// table (docs/research/capture-engine/hostile-round-trip.md) it comes from; a list marked "ours"
// goes beyond E2.

import type { CssContext } from './records.ts'

/** E2: "Drop script, noscript, noembed, noframes". Policy drops: the file runs no script, so a fallback for one is not shown. */
export const SCRIPTING_ELEMENTS: ReadonlySet<string> = new Set([
  'script',
  'noscript',
  'noembed',
  'noframes',
])

/** E2: "Drop link, base, refresh meta"; policy drops, like `SCRIPTING_ELEMENTS`. The `meta` case is judged by its attributes. */
export const HEAD_HAZARD_ELEMENTS: ReadonlySet<string> = new Set(['link', 'base'])

/** Ours: elements that load or embed, or that hold content the serializer does not write. These drop content, not policy. An `iframe` is written by the frame step, not dropped here. */
export const EMBEDDING_ELEMENTS: ReadonlySet<string> = new Set([
  'object',
  'embed',
  'applet',
  'param',
  'template',
  'frame',
  'frameset',
])

/** E2: "Reject HTML-namespace svg, math, image, mglyph, malignmark"; a parser would read them as foreign content. */
export const FOREIGN_LOOKALIKE_ELEMENTS: ReadonlySet<string> = new Set([
  'svg',
  'math',
  'image',
  'mglyph',
  'malignmark',
  // E2 drops animation elements. Real SVG ones are foreign content; in the HTML namespace these are
  // unknown elements whose text a browser shows, so dropping them loses content.
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
])

/** E2: "turn plaintext and xmp into pre". */
export const RENAMED_TO_PRE: ReadonlySet<string> = new Set(['plaintext', 'xmp'])

/** The `iframe` attributes that only set what a frame may do or load. The frame step writes its own `sandbox`, and the rest would loosen it. Dropping them is policy. */
export const IFRAME_POLICY_ATTRIBUTES: ReadonlySet<string> = new Set([
  'sandbox',
  'allow',
  'allowfullscreen',
  'csp',
  'credentialless',
  'referrerpolicy',
  'loading',
])

/** Plan 5.7 and the todo: an `iframe` keeps these attributes and no others; its content comes from `srcdoc`. */
export const IFRAME_ATTRIBUTES: ReadonlySet<string> = new Set([
  'id',
  'class',
  'title',
  'name',
  'width',
  'height',
])

/** The built-in elements to which a parser attaches a declarative shadow root (HTML standard, "attach a shadow root"). */
export const SHADOW_HOST_ELEMENTS: ReadonlySet<string> = new Set([
  'article',
  'aside',
  'blockquote',
  'body',
  'div',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'main',
  'nav',
  'p',
  'section',
  'span',
])

/** Hyphenated names that are not custom elements, and so cannot host a shadow root. */
const RESERVED_HYPHENATED_NAMES: ReadonlySet<string> = new Set([
  'annotation-xml',
  'color-profile',
  'font-face',
  'font-face-src',
  'font-face-uri',
  'font-face-format',
  'font-face-name',
  'missing-glyph',
])

/** True for a name a parser lets host a shadow root: a built-in host, or a valid custom element name. */
export function canHostShadowRoot(name: string): boolean {
  if (SHADOW_HOST_ELEMENTS.has(name)) return true
  return ELEMENT_NAME.test(name) && name.includes('-') && !RESERVED_HYPHENATED_NAMES.has(name)
}

/** Elements whose content is text only, so no tree can hold an element inside them. */
export const TEXT_ONLY_ELEMENTS: ReadonlySet<string> = new Set(['title', 'textarea'])

/**
 * Elements whose text a parser reads as it stands, with no character references, so it is written
 * without escapes. Only a `style` element of a stylesheet record holds text, and the serializer
 * refuses a `<` in it.
 */
export const UNESCAPED_TEXT_ELEMENTS: ReadonlySet<string> = new Set(['style'])

/** E2: "extra newline in pre, textarea, listing"; a parser drops one newline right after the start tag. */
export const LEADING_NEWLINE_ELEMENTS: ReadonlySet<string> = new Set(['pre', 'textarea', 'listing'])

/** The elements a parser never gives an end tag. */
export const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'basefont',
  'bgsound',
  'br',
  'col',
  'embed',
  'frame',
  'hr',
  'img',
  'input',
  'keygen',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

/** E2: "Loaded resources only as data:, a fragment or about:srcdoc#id". A string value on these is dropped. The serializer reports `ping` and `srcdoc` as policy drops first; the verifier's scan still treats them as addresses. */
export const ADDRESS_ATTRIBUTES: ReadonlySet<string> = new Set([
  'src',
  'poster',
  'data',
  'background',
  'action',
  'formaction',
  'ping',
  'srcset',
  'imagesrcset',
  'cite',
  'usemap',
  'manifest',
  'longdesc',
  'codebase',
  'lowsrc',
  'dynsrc',
  // Ours: a page's own document, which only the frame step may write.
  'srcdoc',
])

/**
 * Name prefixes that policy removes: event handlers (`on`), E2's "shadowrootmode and related
 * attributes", and `attributionsrc`.
 */
const POLICY_ATTRIBUTE_PREFIXES: readonly string[] = ['on', 'shadowroot', 'attributionsrc']

/**
 * Attributes that policy removes by name, whatever they hold: `ping` and a page's own `srcdoc`
 * (E2: only the frame step may write one). The prefixes of `POLICY_ATTRIBUTE_PREFIXES` go too.
 */
const POLICY_ATTRIBUTES: ReadonlySet<string> = new Set(['ping', 'srcdoc'])

/** True for an attribute that policy removes: a handler, a shadow-root declaration, an attribution address, `ping` or `srcdoc`. */
export function isPolicyAttribute(name: string): boolean {
  const lowerName = name.toLowerCase()
  return (
    POLICY_ATTRIBUTES.has(lowerName) ||
    POLICY_ATTRIBUTE_PREFIXES.some((prefix) => lowerName.startsWith(prefix))
  )
}

/** E2: "list allowed link schemes". */
const LINK_SCHEMES: ReadonlySet<string> = new Set(['http', 'https', 'mailto', 'tel'])

/**
 * Query, fragment and path parameters whose value is a credential, so an address does not repeat
 * them. Ours, from the names in OAuth 2.0 (RFC 6749, 6750), AWS Signature Version 4 query
 * authentication, Google Cloud signed URLs, Azure shared access signatures, Java servlet
 * sessions and the request-forgery fields of Laravel. `code`, `key` and `state` are too
 * common to list; a caller adds them with `PackOptions.tokenParameters` (D57). Lower case.
 */
export const TOKEN_PARAMETERS: readonly string[] = [
  'access_token',
  'id_token',
  'refresh_token',
  'token',
  'auth',
  'authorization',
  'api_key',
  'apikey',
  'password',
  'passwd',
  'secret',
  'client_secret',
  'signature',
  'sig',
  'x-amz-signature',
  'x-amz-credential',
  'x-amz-security-token',
  'x-goog-signature',
  'sessionid',
  'session_id',
  'sid',
  'jsessionid',
  'otp',
  'reset_token',
  'csrf_token',
  'xsrf_token',
  '_token',
]

/** Elements whose `href` is a link a reader follows. */
export const LINK_ELEMENTS: ReadonlySet<string> = new Set(['a', 'area'])

/** Ours: the image types a resource may carry. None holds markup, which a decoder could treat as active (E4 item 9). */
export const IMAGE_MEDIA_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
])
/** Ours: audio and video types, for the slots that play. */
export const PLAYABLE_MEDIA_TYPES: ReadonlySet<string> = new Set([
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'video/mp4',
  'video/webm',
])

/** Ours: the font types a stylesheet's `@font-face` may load, as `sniffMediaType` names them. */
export const FONT_MEDIA_TYPES: ReadonlySet<string> = new Set([
  'font/woff2',
  'font/woff',
  'font/ttf',
  'font/otf',
])

/**
 * The only places a resource may stand, as "element attribute", with the types each takes. E8 saw
 * a `video/webm` label accepted on `video poster`, so a slot takes one family of types.
 */
export const RESOURCE_SLOTS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['img src', IMAGE_MEDIA_TYPES],
  ['input src', IMAGE_MEDIA_TYPES],
  ['video poster', IMAGE_MEDIA_TYPES],
  ['video src', PLAYABLE_MEDIA_TYPES],
  ['audio src', PLAYABLE_MEDIA_TYPES],
  ['source src', PLAYABLE_MEDIA_TYPES],
])

/**
 * Where a `url()` of a stylesheet may stand, by the context of its handle, with the types it
 * takes. Like `RESOURCE_SLOTS`, one slot takes one family of types.
 */
export const CSS_RESOURCE_SLOTS: Readonly<Record<CssContext, ReadonlySet<string>>> = {
  image: IMAGE_MEDIA_TYPES,
  font: FONT_MEDIA_TYPES,
}

/** E2: "Element names" are lowercase letters, digits and hyphens. */
export const ELEMENT_NAME = /^[a-z][a-z0-9-]*$/
/** E2: "Attribute names by case"; no colon, so every prefixed name fails. */
export const ATTRIBUTE_NAME = /^[a-z][a-z0-9_.-]*$/

/** `lang` and `dir` on `html`, at most this long, keep the charset inside the first 1,024 bytes. */
export const MAX_LANG_LENGTH = 64
export const MAX_DIR_LENGTH = 4

/** The parser stops nesting at 512 open elements, so a deeper tree could not match. */
export const MAX_ELEMENT_DEPTH = 512

/** E1's policy, verbatim. */
export const POLICY =
  "default-src 'none'; img-src data:; media-src data:; font-src data:; style-src 'unsafe-inline' data:; frame-src 'self' data:; base-uri 'none'; form-action 'none'"

/**
 * Presentation attributes that a browser reads as CSS on an SVG element and ignores on an HTML
 * one. The offline scan reads them as CSS on every element, so a value that holds a loading function or needs a full CSS reading is dropped (D45).
 */
const PRESENTATION_ATTRIBUTES: ReadonlySet<string> = new Set([
  'fill',
  'stroke',
  'filter',
  'mask',
  'clip-path',
  'cursor',
  'marker',
  'marker-start',
  'marker-mid',
  'marker-end',
  'color-profile',
])

export const isPresentationAttribute = (name: string): boolean => PRESENTATION_ATTRIBUTES.has(name)

/** A browser strips every character up to and including the space from the start of an address. */
const LAST_STRIPPED_CODE_UNIT = 0x20

/**
 * The scheme a browser reads from an address, or `undefined` for a relative one. A browser removes
 * tab, newline and carriage return anywhere and leading controls and spaces before it looks.
 */
export function linkScheme(address: string): string | undefined {
  const withoutBreaks = address.replace(/[\t\n\r]/g, '')
  let start = 0
  while (
    start < withoutBreaks.length &&
    withoutBreaks.charCodeAt(start) <= LAST_STRIPPED_CODE_UNIT
  ) {
    start += 1
  }
  const cleaned = withoutBreaks.slice(start)
  const colon = cleaned.indexOf(':')
  if (colon < 1) return undefined
  const scheme = cleaned.slice(0, colon).toLowerCase()
  return /^[a-z][a-z0-9+.-]*$/.test(scheme) ? scheme : undefined
}

/** A fragment, or an address with one of the allowed schemes. A relative address is not kept. */
export function isKeptLinkAddress(address: string): boolean {
  if (address.startsWith('#')) return true
  const scheme = linkScheme(address)
  return scheme !== undefined && LINK_SCHEMES.has(scheme)
}

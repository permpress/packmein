import { FONT_FACE_RULE, rewriteSegments } from './css.ts'
import { cssViolation } from './css-check.ts'
import { CssTooLongError } from './css-output.ts'
import { PackmeinError } from './errors.ts'
import { RECORD_LIMITS } from './limits.ts'
import type { LossLog } from './losses.ts'
import type { FontsOption } from './options.ts'
import type { AttributeValue, CssResourceSegment, CssSegment } from './records.ts'
import { cleanCss, HANDLE_WRITTEN_LENGTH } from './sheets.ts'

/** What differs between rewriting a sheet and rewriting a `style` attribute. */
interface RewriteSite {
  /** Names the place in a `control-character-replaced` loss. */
  place: string
  /** Names a neutralized `url()` in a `reference-dropped` loss. */
  reference: string
  /** Names the value in a `style-dropped` loss for text that grew past the limit. */
  tooLong: string
  /** The text is declarations with no rule around it, as an attribute holds. */
  isDeclarationList: boolean
}

export const SHEET_SITE: RewriteSite = {
  place: 'style element',
  reference: 'stylesheet url()',
  tooLong: 'sheet too long once rewritten',
  isDeclarationList: false,
}

const ATTRIBUTE_SITE: RewriteSite = {
  place: 'style attribute',
  reference: 'style attribute url()',
  tooLong: 'style attribute too long once rewritten',
  isDeclarationList: true,
}

/** What a handle becomes in the text: a token in a data address, or the neutral value. */
type UrlFor = (segment: CssResourceSegment) => string

/** Whether a value would pass the verifier's limit once its handles are written, known before any of them takes a token. */
function isTooLongOnceWritten(segments: readonly CssSegment[]): boolean {
  let length = 0
  for (const segment of segments) {
    length += typeof segment === 'string' ? segment.length : HANDLE_WRITTEN_LENGTH
  }
  return length > RECORD_LIMITS.textLength
}

/** Under `local` each removed source counts; under `omit` only each removed rule does, so that a count is a count of rules. */
function noteFontSource(log: LossLog, name: string, fonts: FontsOption): void {
  if (fonts === 'local' || name === FONT_FACE_RULE) log.note('font-omitted', fonts)
}

/**
 * The segments of a sheet or a `style` attribute after the rewriter has neutralized what the file
 * may not load, noting each loss, or `undefined` when it is too long once written. Text is cleaned
 * before it is read, so that the rewriter reads exactly what is written: a control character is a
 * delimiter in CSS, and the replacement that follows it is part of a name. `fonts` other than
 * `embed` removes the font handles, each noted as `font-omitted`.
 */
export function rewrittenSegments(
  log: LossLog,
  segments: readonly CssSegment[],
  site: RewriteSite,
  fonts: FontsOption = 'embed',
): CssSegment[] | undefined {
  let hadControlCharacter = false
  const cleaned = segments.map((segment) => {
    if (typeof segment !== 'string') return segment
    const clean = cleanCss(segment)
    hadControlCharacter ||= clean.hadControlCharacter
    return clean.text
  })
  if (hadControlCharacter) log.note('control-character-replaced', site.place)
  const rewritten = rewriteSegments(cleaned, {
    isDeclarationList: site.isDeclarationList,
    omitFontSources: fonts !== 'embed',
  })
  for (const part of rewritten.neutralized) {
    if (part.what === 'reference') log.note('reference-dropped', site.reference)
    else if (part.what === 'font-source') noteFontSource(log, part.name, fonts)
    else log.note('style-dropped', part.name)
  }
  if (isTooLongOnceWritten(rewritten.segments)) {
    // Escapes and neutral values make text longer, so a value within the limit can pass it here.
    log.note('style-dropped', site.tooLong)
    return undefined
  }
  return rewritten.segments
}

/** Written text holds no `<`: the rewriter writes every one as an escape and a data address holds none. Raw text ends at `</style`. */
export function checkedSheetText(text: string): string {
  if (text.includes('<')) {
    throw new PackmeinError('UNSAFE_OUTPUT', 'the rewritten stylesheet holds a "<"')
  }
  return text
}

/** The segments as text, each handle written as `urlFor` says. */
export function cssText(segments: readonly CssSegment[], urlFor: UrlFor): string {
  return segments
    .map((segment) => (typeof segment === 'string' ? segment : urlFor(segment)))
    .join('')
}

/** `rewrittenSegments` as text, or `''` when the value is too long once written. */
function rewrittenCss(
  log: LossLog,
  segments: readonly CssSegment[],
  site: RewriteSite,
  urlFor: UrlFor,
): string {
  const rewritten = rewrittenSegments(log, segments, site)
  return rewritten === undefined ? '' : cssText(rewritten, urlFor)
}

/**
 * The text of a `style` attribute, or `undefined` when there is none to write. A string or a
 * `{ css }` value goes through the rewriter with no base address, so a reference it holds becomes
 * the neutral value unless it is a handle, which takes a token. A lone handle stands for no CSS.
 * The escaping of quotes and `&` is the attribute writer's, after this text is final.
 */
export function styleAttributeText(
  log: LossLog,
  value: AttributeValue,
  urlFor: UrlFor,
): string | undefined {
  if (typeof value === 'object' && 'resource' in value) {
    log.note('style-dropped', 'style attribute')
    return undefined
  }
  const segments = typeof value === 'string' ? [value] : value.css
  let text: string
  try {
    text = rewrittenCss(log, segments, ATTRIBUTE_SITE, urlFor)
  } catch (error) {
    // Escapes can grow a value past the limit inside the rewriter: that costs the attribute only.
    if (!(error instanceof CssTooLongError)) throw error
    log.note('style-dropped', ATTRIBUTE_SITE.tooLong)
    return undefined
  }
  if (text === '') return undefined
  // `cssViolation` is the verifier's own reader and may refuse text that the rewriter leaves, such
  // as a loader after a `}`: one attribute is then lost, and not the whole file.
  if (cssViolation(text) !== undefined) {
    log.note('style-dropped', 'style attribute refused by the CSS check')
    return undefined
  }
  return text
}

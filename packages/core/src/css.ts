import { tokenTypes as T } from 'css-tree/tokenizer'
import { CssTooLongError, type Mark, type NeutralizedPart, Output } from './css-output.ts'
import {
  decodeEscapes,
  endsInsideName,
  escapeLessThan,
  HANDLE_MARK,
  isClosedComment,
  isClosedString,
  isClosedUrl,
  Tokens,
  trimWhitespace,
  withoutDanglingBackslash,
} from './css-tokens.ts'
import { PackmeinError } from './errors.ts'
import { RECORD_LIMITS } from './limits.ts'
import {
  CSS_CONTEXTS,
  type CssContext,
  type CssResourceSegment,
  type CssSegment,
  type ResourceHandle,
} from './records.ts'

export type { NeutralizedPart } from './css-output.ts'

export interface CssReference {
  /** The address, resolved against `baseUrl`. */
  address: string
  context: CssContext
}

export interface CssRewrite {
  segments: CssSegment[]
  /** Every part that was removed or replaced by the neutral address, in the order of the text. */
  neutralized: NeutralizedPart[]
}

export interface CssRewriteOptions {
  /** Resolves a relative address. Without it, every reference is neutralized. */
  baseUrl?: string
  /**
   * Decides whether the route can supply the bytes of a reference: a handle, `'omit'` to drop a
   * font `src` entry silently, or `undefined` to neutralize the reference.
   */
  handleFor?: (reference: CssReference) => ResourceHandle | 'omit' | undefined
  /**
   * The text is a list of declarations with no rule around it, as a `style` attribute holds. A
   * property name that starts the text or follows a `;` is read as a declaration, so a legacy
   * loader there is removed as it is inside a rule.
   */
  isDeclarationList?: boolean
  /**
   * Remove every font handle from a font `src`, and a `@font-face` rule that is left with no
   * source. Each handle, and each rule, is reported as a `font-source` part. The `fonts` option `local` and `omit`.
   */
  omitFontSources?: boolean
}

/** The eight-byte PNG signature. It loads nothing, keeps a declaration valid and names an allowed type. */
const NEUTRAL_ADDRESS = 'data:image/png;base64,iVBORw0KGgo='
export const NEUTRAL_URL = `url("${NEUTRAL_ADDRESS}")`

/** Functions whose strings are addresses that a handle cannot replace. */
const IMAGE_FUNCTIONS: ReadonlySet<string> = new Set([
  'image-set',
  '-webkit-image-set',
  'image',
  'src',
  'cross-fade',
  '-webkit-cross-fade',
])
const REMOVED_AT_RULES: ReadonlySet<string> = new Set(['import', 'namespace', 'charset'])
const LEGACY_LOADER_PROPERTIES: ReadonlySet<string> = new Set([
  'behavior',
  '-ms-behavior',
  '-moz-binding',
])
/** What a `font-source` part is called when it is a whole `@font-face` rule. */
export const FONT_FACE_RULE = '@font-face rule'

/** The most code units of an address or at-rule that a `NeutralizedPart` names. */
const MAX_REPORTED_NAME_LENGTH = 200

/** Core's language library does not declare `URL`, which Node, Bun, Workers and browsers all have. */
const { URL: AddressParser } = globalThis as unknown as {
  URL?: new (address: string, base?: string) => { href: string }
}

/** The absolute form of `address`, or `undefined` when it has none or no parser exists. */
function resolveAddress(address: string, base: string | undefined): string | undefined {
  if (address === '' || base === undefined || AddressParser === undefined) return undefined
  try {
    return new AddressParser(address, base).href
  } catch {
    return undefined
  }
}

type Block = 'paren' | 'square' | 'curly' | 'font-face'

const CLOSERS: Record<Block, string> = { paren: ')', square: ']', curly: '}', 'font-face': '}' }

const isRuleBlock = (block: Block | undefined) => block === 'curly' || block === 'font-face'

/** One declaration of a rule block, from its property name on. */
interface Declaration {
  start: Mark
  /** The depth of the block stack inside the rule block, where the declaration's own commas and `;` sit. */
  height: number
  isFontSrc: boolean
  sawColon: boolean
  /** The next token starts an entry of a font `src` list. */
  entryPending: boolean
  entryStart: Mark | undefined
  /** Before the comma that follows the last entry written. */
  lastComma: Mark | undefined
}

/** A route's answer that names a resource: `''` and `'omit'` do not. */
const isHandle = (answer: unknown): answer is ResourceHandle =>
  typeof answer === 'string' && answer !== '' && answer !== 'omit'

const misplacedName = (handleContext: CssContext, positionContext: CssContext) =>
  `${handleContext} handle in ${positionContext} position`

const clip = (text: string) => text.slice(0, MAX_REPORTED_NAME_LENGTH)

function refuse(message: string): never {
  throw new PackmeinError('INVALID_INPUT', message)
}

/**
 * One pass over the tokens of a sheet. It never looks back, and each helper that looks ahead
 * returns the index after what it consumed, so the work stays linear in the text and no
 * recursion is used.
 */
class Rewriter {
  private readonly tokens: Tokens
  private readonly handles: ReadonlyMap<number, CssResourceSegment>
  private readonly options: CssRewriteOptions
  private readonly out = new Output()
  private readonly stack: Block[] = []
  /** The first at-keyword of the rule being read, such as `font-face`, until its `{` or `;`. */
  private atRuleName: string | undefined
  private atDeclarationStart = true
  /** The token being read is the first of a statement, which is where an at-rule or `<!--` may stand. */
  private startsStatement = true
  private declaration: Declaration | undefined
  /** Where the `@font-face` rule being read began, so that a rule left with no source can be removed whole. */
  private fontFaceStart: Mark | undefined
  /** Where `@font-face` stood when it began a statement; the rule's own mark once its block opens. */
  private fontFaceKeywordAt: Mark | undefined
  /** A font `src` of the `@font-face` rule being read was removed with no entry left. */
  private fontFaceLostSource = false
  /** How many `src` declarations of the `@font-face` rule being read still hold an entry. */
  private fontFaceSources = 0

  constructor(
    tokens: Tokens,
    handles: ReadonlyMap<number, CssResourceSegment>,
    options: CssRewriteOptions,
  ) {
    this.tokens = tokens
    this.handles = handles
    this.options = options
  }

  run(): CssRewrite {
    let index = 0
    while (index < this.tokens.count) index = this.step(index)
    for (const block of this.stack.toReversed()) this.out.text(CLOSERS[block])
    return { segments: this.out.segments(), neutralized: this.out.neutralized }
  }

  private get isInsideGroup(): boolean {
    const top = this.stack.at(-1)
    return top === 'paren' || top === 'square'
  }

  private step(index: number): number {
    this.startsStatement = this.atDeclarationStart && this.tokens.isSignificant(index)
    if (this.tokens.isSignificant(index)) {
      if (this.atDeclarationStart) {
        this.atDeclarationStart = false
        const next = this.startDeclaration(index)
        if (next !== undefined) return next
      }
      this.startEntryIfPending()
    }
    switch (this.tokens.type(index)) {
      case T.Comment:
        return this.comment(index)
      case T.String:
      case T.BadString:
        return this.string(index)
      case T.Url:
        return this.urlToken(index)
      case T.BadUrl:
        return this.neutralize(clip(this.tokens.raw(index)), index + 1)
      case T.Function:
        return this.functionToken(index)
      case T.AtKeyword:
        return this.atKeyword(index)
      case T.CDO:
        return this.openHtmlComment(index)
      case T.Delim:
        return this.delim(index)
      case T.LeftParenthesis:
        return this.open('paren', index)
      case T.LeftSquareBracket:
        return this.open('square', index)
      case T.LeftCurlyBracket:
        return this.openBlock(index)
      case T.RightParenthesis:
        return this.close('paren', index)
      case T.RightSquareBracket:
        return this.close('square', index)
      case T.RightCurlyBracket:
        return this.closeBlock(index)
      case T.Semicolon:
        return this.semicolon(index)
      case T.Colon:
        return this.colon(index)
      case T.Comma:
        return this.comma(index)
      default:
        return this.copy(index)
    }
  }

  private copy(index: number): number {
    this.out.text(escapeLessThan(this.tokens.raw(index)))
    return index + 1
  }

  /** A comment is inert text unless it holds a `<`, which it cannot escape. */
  private comment(index: number): number {
    const raw = this.tokens.raw(index)
    if (raw.includes('<')) this.out.text('/**/')
    else this.out.text(isClosedComment(raw) ? raw : `${raw}*/`)
    return index + 1
  }

  private string(index: number): number {
    const raw = this.tokens.raw(index)
    this.out.text(escapeLessThan(raw))
    if (this.tokens.type(index) === T.String && !isClosedString(raw)) {
      this.out.text(raw.charAt(0))
    }
    return index + 1
  }

  private delim(index: number): number {
    const raw = this.tokens.raw(index)
    if (raw === '<') return this.writeLessThan('\\3c /**/', index)
    if (raw !== HANDLE_MARK) return this.copy(index)
    const handle = this.handles.get(this.tokens.starts[index] ?? -1)
    if (!handle) return index + 1
    if (handle.context === 'font' && this.options.omitFontSources === true) {
      if (this.canOmitEntry()) return this.omitFontEntry(index + 1)
      // A font handle where no entry can be removed (inside a function, say) is written as the neutral address: the option asked for no font.
      this.out.text(NEUTRAL_URL)
      return index + 1
    }
    if (handle.context === this.context) {
      this.out.resource(handle)
      return index + 1
    }
    // A font only loads from a font `src`, and an image never does: a handle elsewhere is no live address.
    this.out.neutralize({ what: 'misplaced', name: misplacedName(handle.context, this.context) })
    this.out.text(NEUTRAL_URL)
    return index + 1
  }

  /** The comment ends the escape's name, so that what follows cannot join it, as `url(` would. */
  private writeLessThan(text: string, index: number): number {
    this.out.text(text)
    return index + 1
  }

  /** `<!--` is ignored between rules, and elsewhere it is a `<` like any other. */
  private openHtmlComment(index: number): number {
    const isBetweenRules = this.stack.length === 0 && this.startsStatement
    return this.writeLessThan(isBetweenRules ? '/**/' : '\\3c !--/**/', index)
  }

  private open(block: Block, index: number): number {
    this.stack.push(block)
    return this.copy(index)
  }

  private close(block: Block, index: number): number {
    if (this.stack.at(-1) === block) this.stack.pop()
    return this.copy(index)
  }

  private openBlock(index: number): number {
    const isNested = this.isInsideGroup
    const isFontFace = !isNested && this.atRuleName === 'font-face'
    if (isFontFace) {
      this.fontFaceLostSource = false
      this.fontFaceSources = 0
      this.fontFaceStart = this.fontFaceKeywordAt
    }
    this.stack.push(isFontFace ? 'font-face' : 'curly')
    this.out.text('{')
    this.atRuleName = undefined
    // A block nested in a group is part of the group.
    if (!isNested) this.beginStatement()
    return index + 1
  }

  private closeBlock(index: number): number {
    const closing = this.stack.at(-1)
    const removesRule =
      closing === 'font-face' && this.fontFaceLostSource && this.fontFaceStart !== undefined
    if (removesRule) this.removeFontFaceRule()
    if (isRuleBlock(closing)) {
      this.stack.pop()
      this.atRuleName = undefined
      if (this.declaration && this.stack.length < this.declaration.height) {
        this.declaration = undefined
      }
      this.atDeclarationStart = this.declaration === undefined && !this.isInsideGroup
    }
    return removesRule ? index + 1 : this.copy(index)
  }

  /** Forgets the rule written so far, and what was reported for its sources, and reports the rule instead. */
  private removeFontFaceRule(): void {
    if (this.fontFaceStart === undefined) return
    this.out.rewind(this.fontFaceStart)
    this.out.neutralize({ what: 'font-source', name: FONT_FACE_RULE })
    this.fontFaceLostSource = false
  }

  /** A statement ends or starts: no at-rule is being read and the next token may begin a declaration. */
  private beginStatement(): void {
    this.atRuleName = undefined
    this.declaration = undefined
    this.atDeclarationStart = true
  }

  private semicolon(index: number): number {
    // A `;` inside a group belongs to the group.
    if (!this.isInsideGroup) this.beginStatement()
    return this.copy(index)
  }

  private colon(index: number): number {
    const declaration = this.declaration
    if (declaration && !declaration.sawColon && this.stack.length === declaration.height) {
      declaration.sawColon = true
      declaration.entryPending = declaration.isFontSrc
    }
    return this.copy(index)
  }

  private comma(index: number): number {
    const declaration = this.declaration
    if (
      declaration?.isFontSrc &&
      declaration.sawColon &&
      this.stack.length === declaration.height
    ) {
      declaration.lastComma = this.out.mark()
      declaration.entryPending = true
    }
    return this.copy(index)
  }

  /** Reads the property name at the start of a declaration; a legacy loader's declaration is removed. */
  private startDeclaration(index: number): number | undefined {
    const { tokens } = this
    const top = this.stack.at(-1)
    const isInDeclarationList = top === undefined && this.options.isDeclarationList === true
    const isProperty =
      (isRuleBlock(top) || isInDeclarationList) &&
      tokens.type(index) === T.Ident &&
      tokens.type(tokens.nextSignificant(index + 1)) === T.Colon
    if (!isProperty) {
      this.declaration = undefined
      return undefined
    }
    const property = decodeEscapes(tokens.raw(index)).toLowerCase()
    this.declaration = {
      start: this.out.mark(),
      height: this.stack.length,
      isFontSrc: top === 'font-face' && property === 'src',
      sawColon: false,
      entryPending: false,
      entryStart: undefined,
      lastComma: undefined,
    }
    if (this.declaration.isFontSrc) this.fontFaceSources += 1
    if (!LEGACY_LOADER_PROPERTIES.has(property)) return undefined
    return this.dropDeclaration(index, { what: 'removed', name: property })
  }

  private startEntryIfPending(): void {
    const declaration = this.declaration
    if (declaration?.entryPending && this.stack.length === declaration.height) {
      declaration.entryStart = this.out.mark()
      declaration.entryPending = false
    }
  }

  /** Removes the current declaration, whatever was written of it, and skips the rest of it from `from`. */
  private dropDeclaration(from: number, removed: NeutralizedPart | undefined): number {
    const declaration = this.declaration
    if (declaration === undefined) return from + 1
    this.out.rewind(declaration.start)
    this.stack.length = declaration.height
    if (removed) this.out.neutralize(removed)
    const end = this.tokens.runEnd(from, {})
    this.beginStatement()
    return end.resumeAt
  }

  private atKeyword(index: number): number {
    const name = decodeEscapes(this.tokens.raw(index).slice(1)).toLowerCase()
    if (!REMOVED_AT_RULES.has(name)) {
      // A keyword that does not begin its statement (`a @font-face{}`) is no rule that can be removed whole.
      if (name === 'font-face') {
        this.fontFaceKeywordAt = this.startsStatement ? this.out.mark() : undefined
      }
      this.atRuleName ??= name
      return this.copy(index)
    }
    this.out.neutralize({
      what: name === 'import' ? 'import' : 'removed',
      name: clip(this.tokens.raw(index)),
    })
    // An empty comment stays, so that the tokens on both sides cannot join into a `url(`.
    this.out.text('/**/')
    // Away from the start of a statement, or inside a group, the keyword is no rule and its `;`
    // belongs to what is around it, so only the keyword goes.
    if (this.isInsideGroup || !this.startsStatement) return index + 1
    const end = this.tokens.runEnd(index + 1, { blockEnds: true })
    this.beginStatement()
    return end.resumeAt
  }

  private functionToken(index: number): number {
    const raw = this.tokens.raw(index)
    // The browser compares the name after its escapes are read, so `u\72l(` is `url(`.
    const name = decodeEscapes(raw.slice(0, -1)).toLowerCase()
    if (name === 'url') return this.urlFunction(index)
    if (IMAGE_FUNCTIONS.has(name)) {
      return this.neutralize(name, this.tokens.afterGroup(index))
    }
    if (name === 'expression') return this.expression(index)
    this.stack.push('paren')
    return this.copy(index)
  }

  private expression(index: number): number {
    const removed: NeutralizedPart = { what: 'removed', name: 'expression()' }
    if (this.declaration) return this.dropDeclaration(index, removed)
    this.out.neutralize(removed)
    // An empty group stands in. Writing nothing would join the tokens on both sides, as `/` and `*`
    // into a comment that swallows a string's end, and a group keeps an invalid declaration invalid.
    this.out.text('()')
    return this.tokens.afterGroup(index)
  }

  private urlToken(index: number): number {
    const raw = this.tokens.raw(index)
    if (!isClosedUrl(raw)) return this.neutralize(clip(raw), index + 1)
    const address = decodeEscapes(trimWhitespace(raw.slice(4, -1)))
    return this.reference(address, index + 1)
  }

  /** `url("x")`, or a `url(` whose name is escaped: only a closed string with nothing else counts. */
  private urlFunction(index: number): number {
    const { tokens } = this
    const end = tokens.groupEnd(index)
    const next = tokens.afterGroup(index)
    let stringAt = index + 1
    while (tokens.type(stringAt) === T.WhiteSpace) stringAt += 1
    let after = stringAt + 1
    while (tokens.type(after) === T.WhiteSpace) after += 1
    const raw = tokens.raw(stringAt)
    const isLoneString =
      tokens.type(stringAt) === T.String &&
      after === end &&
      end < tokens.count &&
      isClosedString(raw)
    if (!isLoneString) return this.neutralize(clip(tokens.raw(index)), next)
    return this.reference(decodeEscapes(raw.slice(1, -1)), next)
  }

  private get context(): CssContext {
    return this.declaration?.isFontSrc ? 'font' : 'image'
  }

  /** Writes the handle for `address` when the route has one; the neutral address otherwise. */
  private reference(address: string, next: number): number {
    if (address === NEUTRAL_ADDRESS) {
      this.out.text(NEUTRAL_URL)
      return next
    }
    const href = resolveAddress(address, this.options.baseUrl)
    const context = this.context
    const answer =
      href === undefined ? undefined : this.options.handleFor?.({ address: href, context })
    if (answer === 'omit' && this.canOmitEntry()) return this.omitEntry(next)
    if (isHandle(answer)) {
      this.out.resource({ resource: answer, context })
      return next
    }
    return this.neutralize(clip(address), next)
  }

  private neutralize(name: string, next: number): number {
    this.out.neutralize({ what: 'reference', name })
    this.out.text(NEUTRAL_URL)
    return next
  }

  private canOmitEntry(): boolean {
    const declaration = this.declaration
    return (
      declaration?.isFontSrc === true &&
      declaration.entryStart !== undefined &&
      this.stack.length === declaration.height
    )
  }

  /** `omitEntry` for a font source that the `fonts` option leaves out, reported as such. */
  private omitFontEntry(from: number): number {
    const next = this.omitEntry(from)
    this.out.neutralize({ what: 'font-source', name: 'font src' })
    // The declaration is gone when no entry was left; the rule is gone with its last `src`.
    if (this.declaration === undefined) {
      this.fontFaceSources -= 1
      this.fontFaceLostSource = this.fontFaceSources === 0
    }
    return next
  }

  /** Removes the font `src` entry that is being written, with its `format()` and the comma that joined it. */
  private omitEntry(from: number): number {
    const declaration = this.declaration
    if (declaration?.entryStart === undefined) return from
    this.out.rewind(declaration.entryStart)
    const end = this.tokens.runEnd(from, { commaEnds: true })
    if (end.stop === 'comma') {
      declaration.entryPending = true
      return end.resumeAt
    }
    if (declaration.lastComma === undefined) return this.dropDeclaration(from, undefined)
    this.out.rewind(declaration.lastComma)
    // The terminator stays for the main loop: dropping a `;` would join what is on both sides.
    return end.index
  }
}

function cleanText(text: string): string {
  return text.replaceAll('\0', '�').toWellFormed()
}

function rewriteText(
  text: string,
  handles: ReadonlyMap<number, CssResourceSegment>,
  options: CssRewriteOptions,
): CssRewrite {
  const marks = [...handles.keys()]
  const tokens = new Tokens(withoutDanglingBackslash(text), marks)
  return new Rewriter(tokens, handles, options).run()
}

function checkTextLength(length: number): void {
  if (length > RECORD_LIMITS.textLength) {
    throw new CssTooLongError(
      `a stylesheet holds ${length} code units, over ${RECORD_LIMITS.textLength}`,
    )
  }
}

function checkOptions(options: unknown): CssRewriteOptions {
  if (typeof options !== 'object' || options === null) refuse('the CSS options are not an object')
  const { baseUrl, handleFor, isDeclarationList, omitFontSources } = options as Record<
    string,
    unknown
  >
  const checked: CssRewriteOptions = {}
  if (baseUrl !== undefined) {
    if (typeof baseUrl !== 'string' || resolveAddress(baseUrl, baseUrl) === undefined) {
      refuse('baseUrl is not an absolute address')
    }
    checked.baseUrl = baseUrl
  }
  if (handleFor !== undefined) {
    if (typeof handleFor !== 'function') refuse('handleFor is not a function')
    checked.handleFor = handleFor as NonNullable<CssRewriteOptions['handleFor']>
  }
  if (isDeclarationList === true) checked.isDeclarationList = true
  if (omitFontSources === true) checked.omitFontSources = true
  return checked
}

/**
 * Rewrites the references of one sheet of CSS. A `url()` that the route can supply becomes a
 * handle segment; every other address that could load, an `@import`, a legacy loader and any `<`
 * is neutralized or removed, and the text is closed at its end. It throws `INVALID_INPUT` over
 * `RECORD_LIMITS.textLength`, and rewriting its own text again changes nothing.
 */
export function rewriteCss(css: string, options: CssRewriteOptions = {}): CssRewrite {
  if (typeof css !== 'string') refuse('the stylesheet text is not a string')
  checkTextLength(css.length)
  return rewriteText(cleanText(css), new Map(), checkOptions(options))
}

/**
 * The same pass over a sheet that is already split. A handle counts as one opaque, valid `url()`
 * of its context, so that no run of text is rewritten as if it stood alone. Text that holds a
 * reference is neutralized, since no route is asked here.
 */
export function rewriteSegments(
  segments: readonly CssSegment[],
  options: Pick<CssRewriteOptions, 'isDeclarationList' | 'omitFontSources'> = {},
): CssRewrite {
  if (!Array.isArray(segments)) refuse('the stylesheet segments are not a list')
  const count = segments.length
  if (count > RECORD_LIMITS.nodes) {
    refuse(`a stylesheet holds ${count} segments, over ${RECORD_LIMITS.nodes}`)
  }
  let text = ''
  const handles = new Map<number, CssResourceSegment>()
  for (let index = 0; index < count; index += 1) {
    const segment: unknown = segments[index]
    if (typeof segment === 'string') {
      checkTextLength(text.length + segment.length)
      text += cleanText(segment)
      continue
    }
    const { resource, context } = (segment ?? {}) as Partial<CssResourceSegment>
    if (typeof resource !== 'string' || !CSS_CONTEXTS.includes(context as CssContext)) {
      refuse(`segment ${index} of a stylesheet has a shape no record has`)
    }
    // Written as `url(`, a handle would join the name, `@` or `#` before it into one token.
    if (endsInsideName(text)) {
      refuse(`segment ${index} of a stylesheet follows a name`)
    }
    handles.set(text.length, { resource, context: context as CssContext })
    text += HANDLE_MARK
  }
  return rewriteText(text, handles, {
    ...(options.isDeclarationList === true ? { isDeclarationList: true } : {}),
    ...(options.omitFontSources === true ? { omitFontSources: true } : {}),
  })
}

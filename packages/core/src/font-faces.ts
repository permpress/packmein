import { tokenTypes as T } from 'css-tree/tokenizer'
import { decodeEscapes, HANDLE_MARK, Tokens } from './css-tokens.ts'
import { PackmeinError } from './errors.ts'
import type { CssResourceSegment, CssSegment } from './records.ts'
import type { TreeElement } from './tree.ts'

/**
 * At-rules whose block may hold an `@font-face` rule, and which then travel with it. `@layer` is
 * left out: moving a layer block would declare its layer early and change the order of the layers.
 */
const WRAPPING_RULES: ReadonlySet<string> = new Set(['media', 'supports', 'container'])

/** A piece of the sheet text: from `start` up to but not including `end`. */
type Range = readonly [start: number, end: number]

/** The at-rule that is open between its keyword and its `{`, and the rules that wrap it. */
interface Level {
  /** Where the wrapping at-rule starts and where its `{` ends; unused at the top. */
  header: Range
  /** The parts of this level's text that stay, and the parts that leave with the font rules. */
  kept: Range[]
  /** One entry for each rule that left: a font rule, or a wrapper with the font rules it held. */
  taken: Range[][]
  /** Where the text that has not been put in `kept` or `taken` begins. */
  from: number
}

export interface FontFaceSplit {
  /** The sheet without its `@font-face` rules. */
  rest: CssSegment[]
  /** The `@font-face` rules, a rule or a wrapper with the font rules it held in each. */
  fontFaces: CssSegment[][]
  /** How many `@font-face` rules were taken. */
  count: number
}

/** The text of `segments`, with `HANDLE_MARK` in place of each resource, and where each stands. */
function joined(segments: readonly CssSegment[]): {
  text: string
  handles: Map<number, CssResourceSegment>
} {
  const handles = new Map<number, CssResourceSegment>()
  let text = ''
  for (const segment of segments) {
    if (typeof segment === 'string') {
      text += segment
    } else {
      handles.set(text.length, segment)
      text += HANDLE_MARK
    }
  }
  return { text, handles }
}

/** The segments for `ranges` of `text`, each mark turned back into its handle and each run of text joined. */
function segmentsOf(
  text: string,
  handles: ReadonlyMap<number, CssResourceSegment>,
  ranges: readonly Range[],
): CssSegment[] {
  const segments: CssSegment[] = []
  let run = ''
  for (const [start, end] of ranges) {
    for (let at = start; at < end; at += 1) {
      const handle = text[at] === HANDLE_MARK ? handles.get(at) : undefined
      if (handle === undefined) {
        run += text[at]
        continue
      }
      if (run !== '') segments.push(run)
      run = ''
      segments.push({ resource: handle.resource, context: handle.context })
    }
  }
  if (run !== '') segments.push(run)
  return segments
}

/** What the statement being read at one level is, from its first significant token. */
interface Statement {
  /** The index of its first token; undefined between statements. */
  first: number | undefined
  /** Its at-keyword in lower case, when it starts with one. */
  name: string | undefined
}

const NO_STATEMENT: Statement = { first: undefined, name: undefined }

function atKeywordName(tokens: Tokens, index: number): string | undefined {
  if (tokens.type(index) !== T.AtKeyword) return undefined
  return decodeEscapes(tokens.raw(index).slice(1)).toLowerCase()
}

/** Folds a closed wrapping rule into the level around it. */
function closeLevel(level: Level, parent: Level, close: Range): void {
  const [headerStart] = level.header
  level.kept.push([level.from, close[0]])
  parent.kept.push([parent.from, headerStart], level.header, ...level.kept, close)
  if (level.taken.length > 0) parent.taken.push([level.header, ...level.taken.flat(), close])
  parent.from = close[1]
}

/**
 * Takes every top-level `@font-face` rule out of a sheet, keeping the order of the rest, and with
 * it the `@media`, `@supports` and `@container` rules around it (whose other rules stay; an
 * `@layer` block stays whole). Text that the rewriter has written is closed, so every block ends; a sheet that does not
 * balance is left whole, with no rule taken. A handle is one opaque token, as in the rewriter.
 */
export function splitFontFaces(
  segments: readonly CssSegment[],
  wrappers: ReadonlySet<string> = WRAPPING_RULES,
): FontFaceSplit {
  const { text, handles } = joined(segments)
  const whole: FontFaceSplit = {
    rest: segmentsOf(text, handles, [[0, text.length]]),
    fontFaces: [],
    count: 0,
  }
  let tokens: Tokens
  try {
    tokens = new Tokens(text, [...handles.keys()])
  } catch (error) {
    if (error instanceof PackmeinError) return whole
    throw error
  }
  const top: Level = { header: [0, 0], kept: [], taken: [], from: 0 }
  const levels: Level[] = [top]
  let statement = NO_STATEMENT
  let count = 0
  let index = 0
  while (index < tokens.count) {
    if (!tokens.isSignificant(index)) {
      index += 1
      continue
    }
    if (statement.first === undefined)
      statement = { first: index, name: atKeywordName(tokens, index) }
    const level = levels.at(-1) as Level
    switch (tokens.type(index)) {
      case T.Function:
      case T.LeftParenthesis:
      case T.LeftSquareBracket:
        index = tokens.afterGroup(index)
        break
      case T.Semicolon:
        // A `;` ends an at-rule statement; a selector runs on through it until its `{`.
        if (statement.name !== undefined) statement = NO_STATEMENT
        index += 1
        break
      case T.LeftCurlyBracket: {
        const end = tokens.groupEnd(index)
        if (end >= tokens.count) return whole
        const start = tokens.starts[statement.first ?? index] as number
        const stop = tokens.ends[end] as number
        if (statement.name === 'font-face') {
          level.kept.push([level.from, start])
          level.taken.push([[start, stop]])
          level.from = stop
          count += 1
          index = end + 1
        } else if (statement.name !== undefined && wrappers.has(statement.name)) {
          const open = tokens.ends[index] as number
          levels.push({ header: [start, open], kept: [], taken: [], from: open })
          index += 1
        } else {
          index = end + 1
        }
        statement = NO_STATEMENT
        break
      }
      case T.RightCurlyBracket:
        if (levels.length > 1) {
          levels.pop()
          closeLevel(level, levels.at(-1) as Level, [
            tokens.starts[index] as number,
            tokens.ends[index] as number,
          ])
          statement = NO_STATEMENT
        }
        index += 1
        break
      default:
        index += 1
    }
  }
  if (levels.length > 1) return whole
  top.kept.push([top.from, text.length])
  return {
    rest: segmentsOf(text, handles, top.kept),
    fontFaces: top.taken.map((ranges) => segmentsOf(text, handles, ranges)),
    count,
  }
}

/**
 * The `@font-face` rules that left shadow roots, which no engine uses from there (E1). They are
 * written once the document is, in a `style` before the document's own sheets: in CSS Fonts the
 * later of two rules with one family and descriptors wins, and the live page applied no shadow
 * rule, so a document rule must win.
 */
export interface FontHoist {
  /** The rules taken out of shadow-root sheets by what they say, in the order their sheets were written. */
  rules: Map<string, CssSegment[]>
  /** The first document-scope sheet written, with or without a `media`; the rules' `style` goes before it. */
  firstSheet: { style: TreeElement; parent: TreeElement } | undefined
  /** The text of each document-scope sheet written with no `media`, to know which rules the document already holds. */
  documentSheets: CssSegment[][]
  /** The `head`, and where its own scaffold ends, for a `style` that holds the rules when no sheet can. */
  head: { element: TreeElement; scaffoldLength: number } | undefined
}

/** The rules that `omit` removes wherever they stand, a layer block included: nothing is moved, so no layer order changes. */
export const OMIT_WRAPPERS: ReadonlySet<string> = new Set([...WRAPPING_RULES, 'layer'])

export const newFontHoist = (): FontHoist => ({
  rules: new Map(),
  firstSheet: undefined,
  documentSheets: [],
  head: undefined,
})

/** What a run of segments says, handles included, so that two copies of one rule are known as one. */
function ruleKey(segments: readonly CssSegment[]): string {
  return segments
    .map((segment) =>
      typeof segment === 'string'
        ? segment
        : `${HANDLE_MARK}${segment.context}:${segment.resource}${HANDLE_MARK}`,
    )
    .join('')
}

/** Whether the rule still holds a `src` descriptor. */
function hasSource(rule: readonly CssSegment[]): boolean {
  return /\bsrc\s*:/i.test(rule.filter((segment) => typeof segment === 'string').join(''))
}

function hasBalancedParentheses(text: string): boolean {
  let open = 0
  for (const char of text) {
    if (char === '(') open += 1
    else if (char === ')') open -= 1
    if (open < 0) return false
  }
  return open === 0
}

/**
 * Keeps `rules` to be written at the document, each under the sheet's own `media`, which a
 * hoisted rule would otherwise lose. A rule that another shadow root already declared the same way
 * is kept once, because each copy would carry the font's bytes again.
 */
export function holdHoisted(
  hoist: FontHoist,
  rules: readonly CssSegment[][],
  media: string | undefined,
): void {
  // An unclosed parenthesis in a `media` would swallow every rule written after it.
  if (media !== undefined && !hasBalancedParentheses(media)) return
  for (const rule of rules) {
    // A rule whose sources were all left out says nothing; it would only sit before the document's own rule of that family.
    if (!hasSource(rule)) continue
    const written = media === undefined ? rule : [`@media ${media}{`, ...rule, '}']
    const key = ruleKey(written)
    if (!hoist.rules.has(key)) hoist.rules.set(key, written)
  }
}

/** The held rules in order, less those that a document sheet already holds word for word, at its top level or inside a wrapper. */
export function hoistedRules(hoist: FontHoist): CssSegment[] {
  // Most pages hold no shadow font rule. Without one, skip the work below: it splits every document sheet again.
  if (hoist.rules.size === 0) return []
  const carried = new Set(
    hoist.documentSheets.flatMap((sheet) => splitFontFaces(sheet).fontFaces.map(ruleKey)),
  )
  const rules: CssSegment[] = []
  for (const [key, rule] of hoist.rules) {
    if (!carried.has(key)) rules.push(...rule)
  }
  return rules
}

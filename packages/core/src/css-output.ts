import { PackmeinError } from './errors.ts'
import { RECORD_LIMITS } from './limits.ts'
import type { CssResourceSegment, CssSegment } from './records.ts'

/** CSS grew past `RECORD_LIMITS.textLength` when it was rewritten; a caller may drop the one value and go on. */
export class CssTooLongError extends PackmeinError {
  constructor(message: string) {
    super('INVALID_INPUT', message)
  }
}

export interface NeutralizedPart {
  what: 'reference' | 'import' | 'removed' | 'misplaced' | 'font-source'
  name: string
}

/** A place in the output that `Output.rewind` can return to. */
export interface Mark {
  pieces: number
  neutralized: number
  length: number
}

/**
 * What a sheet's rewrite has written so far. Text is bounded as it is written, so a sheet that
 * grows under the rewrite fails at the limit and not after it has used the memory.
 */
export class Output {
  private readonly parts: NeutralizedPart[] = []
  private readonly pieces: (string | CssResourceSegment)[] = []
  private length = 0

  text(text: string): void {
    if (text === '') return
    this.length += text.length
    if (this.length > RECORD_LIMITS.textLength) {
      throw new CssTooLongError(
        `the rewritten stylesheet holds more than ${RECORD_LIMITS.textLength} code units`,
      )
    }
    this.pieces.push(text)
  }

  neutralize(part: NeutralizedPart): void {
    this.parts.push(part)
  }

  /** Every part neutralized so far, in order. */
  get neutralized(): NeutralizedPart[] {
    return this.parts
  }

  resource(segment: CssResourceSegment): void {
    this.pieces.push({ resource: segment.resource, context: segment.context })
  }

  mark(): Mark {
    return { pieces: this.pieces.length, neutralized: this.parts.length, length: this.length }
  }

  /** Forgets everything written, and every part neutralized, since `mark`. */
  rewind(mark: Mark): void {
    this.pieces.length = mark.pieces
    this.parts.length = mark.neutralized
    this.length = mark.length
  }

  /** The pieces with each run of text joined, so that two strings never follow each other. */
  segments(): CssSegment[] {
    const segments: CssSegment[] = []
    let run: string[] = []
    for (const piece of this.pieces) {
      if (typeof piece === 'string') {
        run.push(piece)
        continue
      }
      if (run.length > 0) segments.push(run.join(''))
      run = []
      segments.push(piece)
    }
    if (run.length > 0) segments.push(run.join(''))
    return segments
  }
}

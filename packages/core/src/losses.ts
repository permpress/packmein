import { LOSS_CODES, type Loss } from './report.ts'

export type LossCode = (typeof LOSS_CODES)[number]

/**
 * Whether a loss means the file lacks something the page showed. Such a loss makes a report
 * `partial`; an informational one is listed and leaves the report `complete`. The record is typed
 * on `LOSS_CODES`, so a code added without a line here fails to compile.
 */
export const LOSS_DROPS_CONTENT: Readonly<Record<LossCode, boolean>> = {
  // The frame's document is replaced by an empty one.
  'frame-unreadable': true,
  // A same-origin frame broke a record limit, so it is written empty and the rest of the page stays.
  'frame-over-limit': true,
  // A resource that failed, was blocked or was oversized is missing.
  'resource-unreadable': true,
  // An element the page showed, and what it holds, is gone: an unknown name, an embedding element, an
  // unhostable shadow host. Elements that policy requires dropped use the `-by-policy` code.
  'element-dropped': true,
  // Dropped by policy: `SCRIPTING_ELEMENTS`, `HEAD_HAZARD_ELEMENTS` and a `meta` with `http-equiv`.
  // A reader of the page sees no difference, so the file stays complete (D32).
  'element-dropped-by-policy': false,
  // An attribute the page set is gone: an invalid name, a namespaced or repeated attribute, or an
  // `iframe` attribute outside the allowed few.
  'attribute-dropped': true,
  // Dropped by policy: `isPolicyAttribute` names, any attribute of the root or `head`, an
  // `iframe` permission (D32), and a presentation attribute that holds loading or unreadable CSS (D45).
  'attribute-dropped-by-policy': false,
  // An address the file does not keep, so an image or a link is gone.
  'reference-dropped': true,
  // A resource of a type its slot does not take is missing.
  'media-type-refused': true,
  // SVG and MathML are not written.
  'foreign-content-dropped': true,
  // A node that HTML cannot hold is gone.
  'invalid-nesting-dropped': true,
  // Style that is gone while the text and images stay: a sheet or attribute that was not written, or
  // a part of a sheet that the rewriter removed. The page's look may differ, so the file stays
  // complete (D63). A `url()` that the rewriter neutralized is `reference-dropped` and content.
  'style-dropped': false,
  // The serializer writes no element state yet, whatever `formText` says. This also covers a canvas
  // image. It counts as content until state is written (D33). When the forms and element-state todo
  // lands, flip this to false and report only what `formText: false` leaves out.
  'state-dropped': true,
  // The file is written in standards mode, which the report notes.
  'quirks-mode-changed': false,
  // A shadow root that the walker found but could not read (a faked getter or a hook's bad answer), so what it shows is missing.
  // The Chrome route also adds it, with a count of hosts, for closed roots that the protocol shows and the isolated world cannot read.
  'shadow-root-dropped': true,
  // The page replaced a DOM getter before the walker saved it, so the records may be wrong.
  'getters-replaced': true,
  // A late read could not show its getters clean. The walker saw nothing dropped, so this only
  // informs; a flagged replacement is `getters-replaced` (D50).
  'getters-unverified': false,
  // A repair keeps every text node in order. A retag that removes an `href` adds `reference-dropped`.
  'nesting-repaired': false,
  // A control character in an attribute value or a text node became U+FFFD. It carries no visible
  // text, and a browser replaces or ignores most of them, so the file stays complete.
  'control-character-replaced': false,
  // The capture stopped waiting for the page to load or settle, so late content may be missing.
  // `navigate` in `@packmein/cdp` adds it when a wait ends at its limit with a usable page.
  'wait-timed-out': true,
  // A credential or token parameter was removed from an address, so a saved link may no longer
  // work. The page's text is all there, so the file stays complete (D64).
  'address-cleaned': false,
  // Cookies off also turns off page storage, the Cache API and service workers. The page may have
  // rendered differently, and that is the option's stated cost, so it only informs.
  'storage-disabled': false,
  // The capture ran with `allowPrivateNetwork`, so a saved file may hold content from a private or
  // local address. Nothing is missing; the report says that the policy was off.
  'private-network-allowed': false,
  // The `fonts` option asked for no font files: `local` keeps `local()` sources and `omit` writes no
  // `@font-face`. The reader's device falls back to other fonts, which is the option's stated cost (D27).
  'font-omitted': false,
  // A `link` sheet that the browser did not apply (its request failed, or was never made), so the page never
  // showed its rules: nothing the reader saw is missing (D179). A sheet that was applied but whose rules the
  // page may not read stays `resource-unreadable`.
  'stylesheet-not-applied': false,
}

function isKnownCode(code: string): code is LossCode {
  return (LOSS_CODES as readonly string[]).includes(code)
}

/** A code that is not in `LOSS_CODES`, such as one a route adds, is assumed to drop content: nothing says otherwise. */
export function dropsContent(loss: Loss): boolean {
  return !isKnownCode(loss.code) || LOSS_DROPS_CONTENT[loss.code]
}

const MAX_NAMES_LISTED = 20
const MAX_NAME_LENGTH = 40

/** A name comes from the page, so it is shortened and stripped of anything a log could misread. */
function printable(name: string): string {
  return name.slice(0, MAX_NAME_LENGTH).replace(/[^\x20-\x7e]/g, '?')
}

function detailOf(counts: Map<string, number>): string {
  const entries = [...counts].map(([name, count]) => `${name} (${count})`)
  const listed = entries.slice(0, MAX_NAMES_LISTED).join(', ')
  const unlisted = entries.length - MAX_NAMES_LISTED
  return unlisted > 0 ? `${listed}, and ${unlisted} more` : listed
}

export interface LossLog {
  note: (code: LossCode, name: string) => void
  /** One loss per code, in the order each code first appeared. */
  losses: () => Loss[]
}

export function createLossLog(): LossLog {
  const countsByCode = new Map<LossCode, Map<string, number>>()

  return {
    note(code, name) {
      const counts = countsByCode.get(code) ?? new Map<string, number>()
      const shown = printable(name)
      counts.set(shown, (counts.get(shown) ?? 0) + 1)
      countsByCode.set(code, counts)
    },
    losses() {
      return [...countsByCode].map(([code, counts]) => ({ code, detail: detailOf(counts) }))
    },
  }
}

// What the tests of the page route share: how a host wraps the two scripts, and how records are
// read back as a tree to compare with the tree that Chrome reports.
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  INJECTED_SCRIPT,
  INSTALL_SCRIPT,
  type InstallMode,
  type WalkResult,
} from '@packmein/browser'
import type { CaptureRecord, NodeOp, Report } from '@packmein/core'
import type { TrueElement, TrueNode } from '../src/in-chrome.ts'
import { type FixtureServer, startFixtureServer } from '../src/server.ts'

/** A name that a page cannot know before it runs. */
export const randomHookName = (): string => `pm_${randomUUID().replaceAll('-', '')}`

/** INSTALL_SCRIPT with the two values that a host gives it, as parameters, so that no global holds them. */
export const installScript = (mode: InstallMode, hook: string): string =>
  `((PACKMEIN_MODE, PACKMEIN_HOOK) => {\n${INSTALL_SCRIPT}\n})(${JSON.stringify(mode)}, ${JSON.stringify(hook)})`

/** An expression whose value is the object that `INJECTED_SCRIPT` makes. */
export const injectedExpression = (hook: string): string =>
  `((PACKMEIN_HOOK) => (${INJECTED_SCRIPT}))(${JSON.stringify(hook)})`

/** The walk, returned by value: a page that replaced `JSON` cannot touch it. */
export const walkExpression = (hook: string, options = '{}'): string =>
  `(${injectedExpression(hook)}).walk(${JSON.stringify(options)})`

/** The walk of the copy that the install script made at document start, with no later script in between. */
export const hookWalkExpression = (hook: string, options = '{}'): string =>
  `window[${JSON.stringify(hook)}].walk(document, ${options})`

/** The whole capture; `hooks` is the source of an object of host hooks, which live in the page. */
export const runExpression = (hook: string, options = '{}', hooks = 'undefined'): string =>
  `(${injectedExpression(hook)}).run(${JSON.stringify(options)}, ${hooks})`

export interface RunResult {
  chunks: string[]
  report: Report
}

export const bytesOf = ({ chunks }: RunResult): Buffer => Buffer.from(chunks.join(''), 'base64')

/** A `nodes` record of the top frame: the tree that `treeOfRecords` describes has no frame inside it. */
const isTopFrameNodes = (
  record: CaptureRecord,
): record is Extract<CaptureRecord, { kind: 'nodes' }> =>
  record.kind === 'nodes' && record.frame === 0

/** The light tree that records describe, in the shape of `readTrueTree`. */
export function treeOfRecords(records: readonly CaptureRecord[]): TrueElement {
  const ops: NodeOp[] = records.filter(isTopFrameNodes).flatMap(({ ops: batch }) => batch)
  const nodes = new Map<number, TrueNode>()
  // The light tree has no shadow root: the root, and everything below it, is left out.
  const inShadow = new Set<number>()
  let root: TrueElement | undefined
  for (const op of ops) {
    if (op.op === 'shadow' || inShadow.has(op.parent)) {
      inShadow.add(op.id)
      continue
    }
    const node: TrueNode =
      op.op === 'text'
        ? op.text
        : {
            name: op.name,
            attributes: op.attributes.map(({ name, value }) => [name, String(value)]),
            children: [],
          }
    nodes.set(op.id, node)
    const parent = nodes.get(op.parent)
    if (typeof parent === 'object') parent.children.push(node)
    else if (typeof node === 'object') root = node
  }
  if (root === undefined) throw new Error('the records hold no element')
  return root
}

/** The operations of every `nodes` record of a walk, in order. */
export const opsOf = (result: WalkResult): NodeOp[] =>
  result.records.flatMap((record) => (record.kind === 'nodes' ? record.ops : []))

/** How many `shadow` operations a walk recorded. */
export const shadowOpsOf = (result: WalkResult): number =>
  opsOf(result).filter((op) => op.op === 'shadow').length

/** The mode and the text directly inside each shadow root of a walk, in order. */
export function shadowContentsOf(result: WalkResult): string[][] {
  const ops = opsOf(result)
  return ops.flatMap((op) =>
    op.op === 'shadow'
      ? [
          [
            op.mode,
            ops
              .flatMap((child) =>
                child.op === 'text' && child.parent === op.id ? [child.text] : [],
              )
              .join(''),
          ],
        ]
      : [],
  )
}

/** The ops from `<body>` on, as `name#id<parent`, `shadow#id@host:mode` and `"text"<parent`. */
export function outline(result: WalkResult): string[] {
  const ops = opsOf(result)
  const start = ops.findIndex((op) => op.op === 'element' && op.name === 'body')
  return ops.slice(start).map((op) => {
    if (op.op === 'shadow') return `shadow#${op.id}@${op.host}:${op.mode}`
    if (op.op === 'text') return `"${op.text}"<${op.parent}`
    return `${op.name}#${op.id}<${op.parent}`
  })
}

export interface ServedPages {
  server: FixtureServer
  /** The address of one page, on the first origin. */
  url(name: string): string
  close(): Promise<void>
}

/** Serves each page of `pages` (by file name) under `/pages/` on the fixture server's two origins. */
export async function servePages(pages: Record<string, string | Buffer>): Promise<ServedPages> {
  const root = await mkdtemp(join(tmpdir(), 'pm-pages-'))
  await mkdir(join(root, 'pages'))
  for (const [name, content] of Object.entries(pages))
    await writeFile(join(root, 'pages', name), content)
  const server = await startFixtureServer(root)
  return {
    server,
    url: (name) => `${server.origins[0]}/pages/${name}`,
    async close() {
      await server.close()
      await rm(root, { recursive: true, force: true })
    },
  }
}

/** Runs `work` on each item, `width` at a time, and returns the answers in order. */
export async function inPool<Item, Answer>(
  items: readonly Item[],
  width: number,
  work: (item: Item) => Promise<Answer>,
): Promise<Answer[]> {
  const answers: Answer[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    for (let at = next++; at < items.length; at = next++)
      answers[at] = await work(items[at] as Item)
  }
  await Promise.all(Array.from({ length: width }, worker))
  return answers
}

export type Attempt<Value> =
  | { ok: true; value: Value }
  | { ok: false; code: string | undefined; message: string }

/** An expression that settles to an `Attempt`, so that a refusal's code reaches the test. */
export const attempting = (expression: string): string =>
  `(async () => { try { return { ok: true, value: await (${expression}) } } catch (error) { return { ok: false, code: error && error.code, message: String(error && error.message) } } })()`

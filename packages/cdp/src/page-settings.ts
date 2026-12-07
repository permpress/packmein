import { PackmeinError } from '@packmein/core'
import { type CdpClient, CdpError, type CdpSession } from './client.ts'

/** Plan 5.3: the viewport when the caller names none. */
export const DEFAULT_VIEWPORT = { width: 1280, height: 800, scale: 1 } as const

/** Chrome refuses sizes this large anyway; a smaller bound keeps a wrong number from filling memory. */
const MAX_VIEWPORT_SIDE = 16_384
const MAX_VIEWPORT_SCALE = 8

/** The project's address in the user agent, so that a site owner can see who asked. */
const PROJECT_URL = 'https://github.com/permpress/packmein'

export interface Viewport {
  width: number
  height: number
  scale?: number | undefined
}

export interface PageSettingsOptions {
  /** `false` runs the capture with page scripts off. Default `true`. */
  javascript?: boolean | undefined
  viewport?: Viewport | undefined
  /** The version of packmein that runs the capture, for the user-agent token. */
  version: string
}

/** The settings of one capture, checked and complete, ready to apply to each target. */
export interface PageSettings {
  readonly javascript: boolean
  readonly viewport: { readonly width: number; readonly height: number; readonly scale: number }
  readonly userAgent: string
}

/** What a target is to the capture, as `TargetTree` names it. */
type SettingsTarget = { kind: string; session: CdpSession }

function isWholeNumberIn(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max
}

function checkedViewport(viewport: Viewport | undefined): PageSettings['viewport'] {
  if (viewport === undefined) return { ...DEFAULT_VIEWPORT }
  if (typeof viewport !== 'object' || viewport === null) {
    throw new PackmeinError('INVALID_INPUT', 'the viewport must be an object')
  }
  const { width, height, scale = DEFAULT_VIEWPORT.scale } = viewport
  if (!isWholeNumberIn(width, MAX_VIEWPORT_SIDE) || !isWholeNumberIn(height, MAX_VIEWPORT_SIDE)) {
    throw new PackmeinError(
      'INVALID_INPUT',
      `the viewport width and height must be whole numbers from 1 to ${MAX_VIEWPORT_SIDE}`,
    )
  }
  if (typeof scale !== 'number' || !(scale > 0 && scale <= MAX_VIEWPORT_SCALE)) {
    throw new PackmeinError(
      'INVALID_INPUT',
      `the viewport scale must be above 0 and at most ${MAX_VIEWPORT_SCALE}`,
    )
  }
  return { width, height, scale }
}

/**
 * Chrome's own user agent, which keeps `HeadlessChrome` in it, followed by the token that says
 * packmein is asking. Capture does not pretend to be a person's browser (plan 5.6).
 */
async function identify(client: CdpClient, version: string): Promise<string> {
  const answer = await client.send<{ userAgent?: unknown }>('Browser.getVersion')
  const chrome = answer?.userAgent
  if (typeof chrome !== 'string' || chrome === '') {
    throw new CdpError('protocol', 'Chrome did not say what its user agent is')
  }
  return `${chrome} packmein/${version} (+${PROJECT_URL})`
}

/** Anything but a boolean is a mistake, and scripts must not come on by accident. */
function checkedJavascript(javascript: unknown): boolean {
  if (javascript === undefined) return true
  if (typeof javascript !== 'boolean') {
    throw new PackmeinError('INVALID_INPUT', 'javascript must be true or false')
  }
  return javascript
}

/** The version goes into a header, so it must be plain text. */
function checkedVersion(version: unknown): string {
  if (typeof version !== 'string' || !/^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/.test(version)) {
    throw new PackmeinError('INVALID_INPUT', 'the packmein version is not a plain version string')
  }
  return version
}

/** Checks the options and reads Chrome's user agent once for the whole capture. */
export async function resolvePageSettings(
  client: CdpClient,
  options: PageSettingsOptions,
): Promise<PageSettings> {
  return {
    javascript: checkedJavascript(options.javascript),
    viewport: checkedViewport(options.viewport),
    userAgent: await identify(client, checkedVersion(options.version)),
  }
}

/**
 * Applies the settings to one target before Chrome lets it run: call it from the setup of the page
 * and of each frame. Scripts off and the user agent go to the page and every frame, whatever its
 * process, so that a cross-origin frame obeys too. The viewport goes to the page only, because a
 * frame's size is its element's. A worker gets the user agent through `Network`; a popup or any other target gets nothing.
 */
export async function applyPageSettings(
  target: SettingsTarget,
  settings: PageSettings,
): Promise<void> {
  const { session } = target
  // A worker's own requests carry the token too. It has no `Emulation` domain, only `Network`.
  if (target.kind === 'worker') {
    await session.send('Network.setUserAgentOverride', { userAgent: settings.userAgent })
    return
  }
  if (target.kind !== 'page' && target.kind !== 'frame') return
  if (!settings.javascript) {
    await session.send('Emulation.setScriptExecutionDisabled', { value: true })
  }
  await session.send('Emulation.setUserAgentOverride', { userAgent: settings.userAgent })
  if (target.kind === 'page') await applyViewport(target, settings)
}

/**
 * Sets the viewport of a page. A prerendered page takes it when it becomes the page on show, as
 * `TargetTreeOptions.onPrerenderShown` reports, because it is set up as a frame, which has none.
 */
export async function applyViewport(
  target: Pick<SettingsTarget, 'session'>,
  settings: PageSettings,
): Promise<void> {
  const { width, height, scale } = settings.viewport
  await target.session.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: scale,
    mobile: false,
  })
}

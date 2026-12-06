import type { CaptureOptions } from '@packmein/cdp'

/**
 * The options that a supplied browser cannot honour, by name. `cookies: 'off'` needs a profile
 * preference written before launch, and a profile is a folder on this machine. A cookie file and
 * `isolated` work, because the capture's own context carries them.
 */
export function unsupportedForEndpoint(options: {
  cookies?: CaptureOptions['cookies'] | undefined
}): string[] {
  // Read once: a getter may answer differently the second time.
  const { cookies } = options
  if (cookies === 'off') return ["cookies: 'off'"]
  if (typeof cookies === 'object' && cookies !== null && 'profile' in cookies) {
    return ['cookies.profile']
  }
  return []
}

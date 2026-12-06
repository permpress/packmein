import type { CaptureOptions } from '@packmein/cdp'

/**
 * The options that a supplied browser cannot honour, by name. `cookies: 'off'` needs a profile
 * preference written before launch, and `cookies.profile` needs a profile folder on this machine,
 * where a supplied browser may run elsewhere. A cookie file and `isolated` work, because the
 * capture's own context carries them.
 */
export function unsupportedForEndpoint(options: {
  cookies?: CaptureOptions['cookies'] | undefined
}): string[] {
  const { cookies } = options
  if (cookies === 'off') return ["cookies: 'off'"]
  if (typeof cookies === 'object' && cookies !== null && 'profile' in cookies) {
    return ['cookies.profile']
  }
  return []
}

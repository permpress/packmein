import { type CdpClient, CdpError } from './client.ts'
import type { CaptureContext } from './context.ts'

// A domain comes from the page, and an error message should stay short.
const MAX_DOMAINS_NAMED = 5
const MAX_DOMAIN_LENGTH = 100

export interface StoredCookie {
  name: string
  domain: string
}

/** Chrome's answer is untrusted: anything but a list of cookies with text names and domains is a protocol failure. */
function readCookies(answer: unknown): StoredCookie[] {
  const cookies = (answer as { cookies?: unknown } | null | undefined)?.cookies
  if (!Array.isArray(cookies)) {
    throw new CdpError('protocol', 'Storage.getCookies answered without a list of cookies')
  }
  return cookies.map((cookie: unknown) => {
    const { name, domain } = (cookie ?? {}) as Record<string, unknown>
    if (typeof name !== 'string' || typeof domain !== 'string') {
      throw new CdpError('protocol', 'Storage.getCookies answered with a malformed cookie')
    }
    return { name, domain }
  })
}

/** Every cookie that the browser holds for `context`, as its name and domain. Values are never read. */
export async function storedCookies(
  client: CdpClient,
  context: CaptureContext,
  options: { signal?: AbortSignal | undefined } = {},
): Promise<StoredCookie[]> {
  const answer = await client.send(
    'Storage.getCookies',
    { browserContextId: context.browserContextId },
    options,
  )
  return readCookies(answer)
}

/**
 * Fails when `context` holds a cookie. With cookies off none can exist, so one means that Chrome
 * ignored the profile preference (it is Chrome's private setting and may change in a release), and a
 * file saved on that promise would be wrong. The message names domains, never names or values.
 */
export async function requireNoStoredCookies(
  client: CdpClient,
  context: CaptureContext,
  options: { signal?: AbortSignal | undefined } = {},
): Promise<void> {
  const cookies = await storedCookies(client, context, options)
  if (cookies.length === 0) return
  const domains = [...new Set(cookies.map(({ domain }) => domain.slice(0, MAX_DOMAIN_LENGTH)))]
  const named = domains.slice(0, MAX_DOMAINS_NAMED).map((domain) => JSON.stringify(domain))
  const more = domains.length > named.length ? ` and ${domains.length - named.length} more` : ''
  throw new CdpError(
    'cookies-stored',
    `cookies are off, yet Chrome stored ${cookies.length} (domains: ${named.join(', ')}${more}); this Chrome ignored the setting, so cookies: 'off' cannot be honored with this Chrome`,
  )
}

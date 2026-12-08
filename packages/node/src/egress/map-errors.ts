import { PackmeinError } from '@packmein/cdp'
import { isPolicyRefusal, loggedName, type Refusal } from './proxy.ts'

/** A request that Chrome reported as failed, with the host's own clock at its start and end. */
export interface RequestFailure {
  url: string
  /** Chrome's `errorText`, such as `net::ERR_SOCKS_CONNECTION_FAILED`. */
  errorText: string
  /** Milliseconds since the epoch, from the clock that stamps the refusal log. */
  startedAt: number
  endedAt: number
}

// A refused tunnel is `ERR_SOCKS_CONNECTION_FAILED`, a navigation can end as `ERR_ABORTED`, and a
// public address that Chrome first tried over https (its upgrade of plain addresses) can end as
// `ERR_BLOCKED_BY_CLIENT`. The text cannot tell a policy refusal from a dead host, so any network
// error counts and the log has the last word.
const NETWORK_ERROR_PREFIX = 'net::ERR_'
// The two clocks are read at different moments, so a stamp may fall just outside the window.
const WINDOW_SLACK_MS = 100
const DEFAULT_PORTS: Record<string, number> = { 'http:': 80, 'https:': 443 }
const RANGE_NAMES: Record<NonNullable<Refusal['addressClass']>, string> = {
  local: 'private or local',
  reserved: 'reserved',
  metadata: 'metadata',
  numeric: 'numeric form',
  public: 'public',
  unparseable: 'unreadable',
}

function withoutTrailingDot(host: string): string {
  return host.toLowerCase().replace(/\.$/, '')
}

/** The host and port a proxy would have seen for `url`; `undefined` when it is not a web address. */
function destinationOf(url: string): { host: string; port: number } | undefined {
  try {
    const { protocol, hostname, port } = new URL(url)
    const defaultPort = DEFAULT_PORTS[protocol]
    if (defaultPort === undefined) return undefined
    const host = hostname.startsWith('[') ? hostname.slice(1, -1) : hostname
    return { host: withoutTrailingDot(host), port: port === '' ? defaultPort : Number(port) }
  } catch {
    return undefined
  }
}

/**
 * The `BLOCKED_ADDRESS` error when the proxy's policy refused the request that failed, else
 * `undefined`. The refusal must be the policy's (not a dead host or a bad client), for the same
 * host and port, inside the request's time window. The message names the host and the kind of
 * range, never the whole address, which may carry a token.
 */
export function blockedFrom(
  refused: readonly Refusal[],
  failure: RequestFailure,
): PackmeinError | undefined {
  if (!failure.errorText.startsWith(NETWORK_ERROR_PREFIX)) return undefined
  const destination = destinationOf(failure.url)
  if (!destination) return undefined
  const host = loggedName(destination.host)
  const match = refused.find(
    (refusal) =>
      isPolicyRefusal(refusal) &&
      refusal.port === destination.port &&
      withoutTrailingDot(refusal.name) === host &&
      refusal.at >= failure.startedAt - WINDOW_SLACK_MS &&
      refusal.at <= failure.endedAt + WINDOW_SLACK_MS,
  )
  if (!match) return undefined
  const range = RANGE_NAMES[match.addressClass ?? 'reserved']
  return new PackmeinError('BLOCKED_ADDRESS', `${host} is in a blocked address range (${range})`)
}

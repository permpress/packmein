// A Chrome behind the product's egress proxy, with a resolver and a connector that keep every
// destination on this machine: the name `public.test` stands for a public address, and the
// connector sends whatever connects to it to a site on loopback. Nothing leaves the machine.
import { connect } from 'node:net'
import { CdpClient } from '@packmein/cdp'
import { type LaunchedChrome, launchChrome } from '@packmein/node'
import { launchChromeVia, startEgressProxy } from '@packmein/node/harness'
import { closeTab, openTab, type Tab } from './cdp-helpers.ts'
import { type Site, type SiteFile, startSite } from './request-site.ts'
import { withinLimit } from './step-limit.ts'

/** A public address that no connection ever reaches: the connector sends it to the site. */
export const PUBLIC_ADDRESS = '93.184.216.34'
export const PUBLIC_NAME = 'public.test'
const STEP_LIMIT_MS = 100_000

export interface EgressSession {
  site: Site
  client: CdpClient
  launched: LaunchedChrome
  /** The port of the site on loopback, which stands for a private service. */
  privatePort: number
  /** Where `public.test` leads: the same site, reached through the proxy. */
  publicOrigin: string
}

async function withClient<T>(
  launch: () => Promise<LaunchedChrome>,
  use: (client: CdpClient, launched: LaunchedChrome) => Promise<T>,
): Promise<T> {
  const launched = await withinLimit('launching the browser', STEP_LIMIT_MS, launch())
  const client = new CdpClient(launched.connection)
  try {
    return await use(client, launched)
  } finally {
    await withinLimit('closing the browser', STEP_LIMIT_MS, launched.close())
  }
}

/** Runs `use` with the public launcher: the real resolver and connector, nothing injected. */
export function withProductChrome<T>(
  options: Parameters<typeof launchChrome>[0],
  use: (client: CdpClient, launched: LaunchedChrome) => Promise<T>,
): Promise<T> {
  return withClient(() => launchChrome(options), use)
}

/** Runs `use` with a site on loopback and a Chrome that reaches it only as `public.test`, by the policy of the default mode. */
export async function withEgressSite<T>(
  files: (origins: [string, string]) => Record<string, SiteFile>,
  use: (session: EgressSession) => Promise<T>,
): Promise<T> {
  const site = await startSite(files)
  const privatePort = Number(new URL(site.origins[0]).port)
  const proxy = await startEgressProxy({
    policy: { allowPrivateNetwork: false },
    lookup: async (name) => {
      if (name !== PUBLIC_NAME) throw new Error(`no such name: ${name}`)
      return [{ address: PUBLIC_ADDRESS }]
    },
    connector: async (address) => {
      if (address !== PUBLIC_ADDRESS) throw new Error(`unexpected connection to ${address}`)
      const socket = connect(privatePort, '127.0.0.1')
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve)
        socket.once('error', reject)
      })
      return socket
    },
  })
  try {
    return await withClient(
      () =>
        launchChromeVia({}, async () => ({
          proxyPort: proxy.port,
          refused: proxy.refused,
          stop: async () => {},
        })),
      (client, launched) =>
        use({ site, client, launched, privatePort, publicOrigin: `http://${PUBLIC_NAME}` }),
    )
  } finally {
    await proxy.close()
    await site.close()
  }
}

export async function inEgressTab<T>(client: CdpClient, use: (tab: Tab) => Promise<T>): Promise<T> {
  const tab = await withinLimit('opening a tab', STEP_LIMIT_MS, openTab(client))
  try {
    return await use(tab)
  } finally {
    await withinLimit('closing a tab', STEP_LIMIT_MS, closeTab(tab))
  }
}

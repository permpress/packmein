// Tells from a page's events whether the service workers it registered have finished starting.
import type { DevToolsEvent } from './chrome.ts'

interface WorkerVersion {
  versionId: string
  scriptURL: string
  status: string
}

// A version that is installed has loaded its script and run it, and it may wait for another to
// leave before it activates; one that is activated has done so; one that is redundant failed to
// install or was replaced. None loads anything more for the page.
const FINISHED = new Set(['installed', 'activating', 'activated', 'redundant'])

const isOfThePage = (scriptURL: string) => /^https?:/.test(scriptURL)

/**
 * Whether every service worker that the page registered has reached a state in which it loads
 * nothing more, by the latest report of each version. The workers of Chrome's own extensions are
 * not the page's, so they are left out. A page that registers none is settled.
 */
export function serviceWorkersAreSettled(events: readonly DevToolsEvent[]): boolean {
  const latest = new Map<string, WorkerVersion>()
  // A version whose script is answered with an error status stays new, so that answer ends it too.
  const addressesWithErrorStatus = new Set<string>()
  for (const { method, params } of events) {
    if (method === 'ServiceWorker.workerVersionUpdated') {
      for (const version of (params as { versions: WorkerVersion[] }).versions)
        latest.set(version.versionId, version)
    } else if (method === 'Network.responseReceived') {
      const { response } = params as { response: { url: string; status: number } }
      if (response.status >= 400) addressesWithErrorStatus.add(response.url)
    }
  }
  return [...latest.values()].every(
    ({ scriptURL, status }) =>
      !isOfThePage(scriptURL) || FINISHED.has(status) || addressesWithErrorStatus.has(scriptURL),
  )
}

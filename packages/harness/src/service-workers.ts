// Tells from a page's events whether the service workers it registered have finished starting.
import type { DevToolsEvent } from './chrome.ts'

interface WorkerVersion {
  versionId: string
  scriptURL: string
  status: string
}

// A version that is installed has loaded its script and run it, and it may wait for another to
// leave before it activates; one that is activated has done so; one that is redundant failed to
// install or was replaced. None loads anything more for the page. A version whose script is
// answered with an error status stays new, so that answer ends it too.
const FINISHED = new Set(['installed', 'activating', 'activated', 'redundant'])

/**
 * Whether every service worker of a web address has reached a state in which it loads nothing more, by the latest report of
 * each version. The workers that Chrome's own extensions carry are not of the page, so they are
 * left out. A page that registers none is settled.
 */
export function serviceWorkersAreSettled(events: readonly DevToolsEvent[]): boolean {
  const latest = new Map<string, WorkerVersion>()
  const unfetchable = new Set<string>()
  for (const { method, params } of events) {
    if (method === 'ServiceWorker.workerVersionUpdated') {
      for (const version of (params as { versions: WorkerVersion[] }).versions)
        latest.set(version.versionId, version)
    } else if (method === 'Network.responseReceived') {
      const { response } = params as { response: { url: string; status: number } }
      if (response.status >= 400) unfetchable.add(response.url)
    }
  }
  return [...latest.values()].every(
    ({ scriptURL, status }) =>
      !/^https?:/.test(scriptURL) || FINISHED.has(status) || unfetchable.has(scriptURL),
  )
}

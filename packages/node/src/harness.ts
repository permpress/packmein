// For the test harness only: the launcher with a route of its own, the egress proxy with a resolver
// and a connector that a test supplies, and the switches of a browser that someone else starts.
// The product never imports this file, and `index.ts` does not export it, so a caller of
// `launchChrome` cannot reach a browser that skips the policy.
export {
  type EgressProxy,
  type EgressProxyOptions,
  startEgressProxy,
} from './egress/proxy.ts'
export {
  chromeSwitches,
  launchChromeVia,
  PREFERENCES,
  type Route,
  type TestSettings,
} from './launch.ts'

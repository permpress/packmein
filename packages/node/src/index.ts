export { type FindChromeOptions, findChrome } from './find.ts'
export {
  DEFAULT_LAUNCH_MS,
  type LaunchChromeOptions,
  type LaunchedChrome,
  launchChrome,
} from './launch.ts'
export {
  DEFAULT_MAX_MESSAGE_BYTES,
  PipeCloseError,
  type PipeCloseReason,
  type PipeConnection,
  type PipeConnectionOptions,
  pipeConnection,
} from './pipe.ts'
export { type ChromeVersion, chromeVersion, MIN_CHROME_MAJOR } from './version.ts'

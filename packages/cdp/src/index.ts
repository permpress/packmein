export {
  CdpClient,
  type CdpClientOptions,
  CdpError,
  type CdpErrorKind,
  type CdpEvent,
  type CdpEventListener,
  type CdpSendOptions,
  type CdpSession,
  DEFAULT_MAX_MESSAGE_CHARS,
  DEFAULT_TIMEOUT_MS,
} from './client.ts'
export type { CdpConnection } from './connection.ts'
export { type CaptureContext, createContext, type OpenedPage, openPage } from './context.ts'
export * from './reexports.ts'
export {
  DEFAULT_MAX_TARGETS,
  type LocalFrame,
  type Target,
  type TargetKind,
  TargetTree,
  type TargetTreeOptions,
} from './targets.ts'

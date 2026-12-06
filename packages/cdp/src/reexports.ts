// The package table gives `node` and `cli` no line for core (scripts/check-package-direction.mjs),
// so they take the core names they need from here.
export type {
  CaptureItem,
  CaptureOptions,
  ErrorCode,
  FetchResource,
  Loss,
  Report,
  Sink,
  Spool,
  Verifier,
} from '@packmein/core'
export { memorySpool, PackmeinError, pack } from '@packmein/core'

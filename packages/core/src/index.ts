export { base64Chunks, encodeUtf8 } from './bytes.ts'
export {
  type CssReference,
  type CssRewrite,
  type CssRewriteOptions,
  type NeutralizedPart,
  rewriteCss,
  rewriteSegments,
} from './css.ts'
export { ERROR_CODES, type ErrorCode, PackmeinError } from './errors.ts'
export type {
  CaptureFrame,
  CaptureHooks,
  FetchResource,
  FrameIdentity,
  FrameRequest,
  ResourceRequest,
} from './hooks.ts'
export {
  boundsViolation,
  DEFAULT_FRAME_DEPTH,
  DEFAULT_REPAIR_STEPS,
  DEFAULT_RESOURCE_BYTES,
  DEFAULT_TOTAL_BYTES,
  MAX_FRAME_DEPTH,
  RECORD_LIMITS,
} from './limits.ts'
export { LOSS_DROPS_CONTENT } from './losses.ts'
export { matchTrees } from './match.ts'
export {
  type AbortSignalLike,
  type CaptureOptions,
  type FontsOption,
  OPTION_DEFAULTS,
} from './options.ts'
export { type PackOptions, pack } from './pack.ts'
export { type PathStep, parsePath } from './path.ts'
export type {
  Attribute,
  AttributeValue,
  CaptureItem,
  CaptureRecord,
  CssContext,
  CssResourceSegment,
  CssSegment,
  ElementOp,
  ElementState,
  FrameId,
  FrameRecord,
  NodeId,
  NodeOp,
  NodesRecord,
  ResourceChunk,
  ResourceHandle,
  ResourceRecord,
  ShadowOp,
  StateRecord,
  StylesheetRecord,
  TextOp,
} from './records.ts'
export {
  classifyDifference,
  type RepairClass,
  type RepairKind,
  type RepairStep,
  repairLosses,
  repairOnce,
  type Settled,
  type SettleOptions,
  settleNesting,
} from './repair.ts'
export {
  GETTERS_SOURCES,
  type GettersSource,
  LOSS_CODES,
  type Loss,
  REPORT_FLAGS,
  type Report,
  type ReportFlag,
  type ReportResource,
  type ResourceOutcome,
  SHADOW_ROOTS_SOURCES,
  type ShadowRootsSource,
} from './report.ts'
export { type FieldFacts, isSecretField, isTypedText } from './rules.ts'
export {
  type FrameInput,
  type ResourceUse,
  type SerializeContext,
  type SerializedFrame,
  serializeFrame,
} from './serialize.ts'
export { chooseTokenPrefix, createTokenCounter } from './serialize-tokens.ts'
export { memorySpool, type Sink, type Spool } from './spool.ts'
export type {
  TreeComment,
  TreeDocument,
  TreeElement,
  TreeNode,
  Verifier,
  VerifyFailure,
  VerifyResult,
} from './tree.ts'
export { writeTree } from './tree.ts'

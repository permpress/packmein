// The buffer sizes that research E3 (docs/research/capture-engine/byte-retrieval.md) used when it
// found that Chrome keeps a body readable after a navigation. They are E3's numbers, not a
// measurement of what holding them costs the host: how much of a body the host reads, and when,
// is for the code that reads bodies.

/** All bodies that Chrome may keep for one session: 1 GiB. */
export const MAX_TOTAL_BUFFER_BYTES = 1024 * 1024 * 1024

/** One body that Chrome may keep: 512 MiB. */
export const MAX_RESOURCE_BUFFER_BYTES = 512 * 1024 * 1024

/** The parameters of `Network.enable` and of `Network.configureDurableMessages`. */
export const NETWORK_BUFFER_LIMITS = {
  maxTotalBufferSize: MAX_TOTAL_BUFFER_BYTES,
  maxResourceBufferSize: MAX_RESOURCE_BUFFER_BYTES,
} as const

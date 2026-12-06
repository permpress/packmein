/** Tells close listeners once, however many times a connection is ended. */
export interface CloseSignal {
  readonly ended: boolean
  /** Tells every listener, and returns true; returns false when the signal had ended already. */
  end(reason?: Error): boolean
  /** A listener added after the end still hears of it, on the next turn. */
  onClose(listener: (reason?: Error) => void): void
}

export function closeSignal(): CloseSignal {
  const listeners: Array<(reason?: Error) => void> = []
  let ended = false
  let endReason: Error | undefined

  // A listener that throws must not stop the others, or end the host process.
  const tell = (listener: (reason?: Error) => void, reason?: Error) => {
    try {
      listener(reason)
    } catch {}
  }

  return {
    get ended() {
      return ended
    },
    end(reason) {
      if (ended) return false
      ended = true
      endReason = reason
      for (const listener of listeners) tell(listener, reason)
      return true
    },
    onClose(listener) {
      if (ended) queueMicrotask(() => tell(listener, endReason))
      else listeners.push(listener)
    },
  }
}

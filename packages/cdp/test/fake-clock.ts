import type { Clock } from '../src/wait.ts'

interface Sleeper {
  at: number
  wake: () => void
}

/** A clock that moves only when a test says so, so that a 60-second deadline takes no time. */
export class FakeClock implements Clock {
  #time = 0
  readonly #sleepers = new Set<Sleeper>()

  now(): number {
    return this.#time
  }

  /** Timers that have not run out and have not been cancelled. */
  get pending(): number {
    return this.#sleepers.size
  }

  sleep(ms: number, signal: AbortSignal): Promise<void> {
    // A timer that can never fire would hang a test; fail it loudly instead.
    if (!Number.isFinite(ms)) throw new Error(`a timer of ${ms} ms`)
    return new Promise((resolve) => {
      const sleeper: Sleeper = { at: this.#time + ms, wake: () => resolve() }
      const cancel = () => {
        this.#sleepers.delete(sleeper)
        resolve()
      }
      sleeper.wake = () => {
        signal.removeEventListener('abort', cancel)
        this.#sleepers.delete(sleeper)
        resolve()
      }
      this.#sleepers.add(sleeper)
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) cancel()
    })
  }

  /** Moves time forward, running each timer at its own moment and letting what it wakes run. */
  async advance(ms: number): Promise<void> {
    const target = this.#time + ms
    for (;;) {
      const next = [...this.#sleepers]
        .filter((sleeper) => sleeper.at <= target)
        .sort((a, b) => a.at - b.at)[0]
      if (next === undefined) break
      this.#time = Math.max(this.#time, next.at)
      next.wake()
      await settle()
    }
    this.#time = target
    await settle()
  }
}

/** Lets every promise reaction that is ready run. One turn of the event loop is enough while every wait runs on promises only. */
export async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

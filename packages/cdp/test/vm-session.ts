import { createContext, runInContext } from 'node:vm'
import { CdpError, type CdpEventListener, type CdpSession } from '../src/client.ts'

export interface VmSession {
  session: CdpSession
  /** Each `Runtime.evaluate` expression that was sent, in order. */
  expressions: string[]
  /** What the context holds under `name`, for checking that a result was released. */
  holds(name: string): boolean
  /** Delivers an event to the session's listeners. */
  emit(method: string, params?: unknown): void
}

/**
 * A session whose `Runtime.evaluate` runs the expression in a separate JavaScript context, as a
 * page's isolated world would. Other methods answer with `answers[method]`.
 */
export function vmSession(
  answers: Record<string, unknown | ((params: unknown) => unknown)> = {},
  options: {
    failOn?: (expression: string) => Error | undefined
    /** Changes an expression before it runs, as a different page would answer it differently. */
    rewrite?: (expression: string) => string
  } = {},
): VmSession {
  const world = createContext({})
  const expressions: string[] = []
  const listeners = new Set<CdpEventListener>()
  const session: CdpSession = {
    sessionId: 'vm',
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async send(method, params, sendOptions) {
      if (sendOptions?.signal?.aborted) throw sendOptions.signal.reason
      if (method !== 'Runtime.evaluate') {
        const answer = answers[method]
        return (typeof answer === 'function' ? answer(params) : answer) as never
      }
      const { expression } = params as { expression: string }
      expressions.push(expression)
      const failure = options.failOn?.(expression)
      if (failure) throw failure
      try {
        return {
          result: { value: runInContext(options.rewrite?.(expression) ?? expression, world) },
        } as never
      } catch (error) {
        return {
          exceptionDetails: { text: 'Uncaught', exception: { description: String(error) } },
        } as never
      }
    },
  }
  return {
    session,
    expressions,
    holds: (name) => Object.hasOwn(world as object, name),
    emit(method, params) {
      for (const listener of [...listeners]) listener({ method, params, sessionId: 'vm' })
    },
  }
}

export const contextGone = (): CdpError =>
  new CdpError('command', 'Cannot find context with specified id', { chromeCode: -32000 })

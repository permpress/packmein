import { createContext, runInContext } from 'node:vm'
import { CdpError, type CdpEventListener, type CdpSession } from '../src/client.ts'

export interface VmSession {
  session: CdpSession
  /** Each `Runtime.evaluate` expression that was sent, in order. */
  expressions: string[]
  /** The context id of each `Runtime.evaluate`, in order. */
  contextIds: Array<number | undefined>
  /** What a context holds under `name`, for checking that a result was released. */
  holds(name: string, contextId?: number): boolean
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
    /** Runs in each new context before anything else, as a page's global would already hold. */
    setup?: string
  } = {},
): VmSession {
  // One JavaScript context per context id, as Chrome keeps one per world.
  const worlds = new Map<number, object>()
  const worldOf = (contextId: number) => {
    let world = worlds.get(contextId)
    if (world === undefined) {
      world = createContext({})
      runInContext(`var window = globalThis;${options.setup ?? ''}`, world)
      worlds.set(contextId, world)
    }
    return world
  }
  const expressions: string[] = []
  const contextIds: Array<number | undefined> = []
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
      const { expression, contextId, returnByValue } = params as {
        expression: string
        contextId?: number
        returnByValue?: boolean
      }
      expressions.push(expression)
      contextIds.push(contextId)
      // Without a context id Chrome evaluates in the page's own world, which these tests never mean.
      if (contextId === undefined) throw new Error('the evaluation named no context')
      // Without `returnByValue` Chrome answers with a remote object, not the value.
      if (returnByValue !== true) return { result: { type: 'object' } } as never
      const failure = options.failOn?.(expression)
      if (failure) throw failure
      try {
        const value = runInContext(options.rewrite?.(expression) ?? expression, worldOf(contextId))
        // The value crosses the protocol as JSON, as Chrome sends it.
        return {
          result: { value: value === undefined ? undefined : JSON.parse(JSON.stringify(value)) },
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
    contextIds,
    holds: (name, contextId = 1) => Object.hasOwn(worlds.get(contextId) ?? {}, name),
    emit(method, params) {
      for (const listener of [...listeners]) listener({ method, params, sessionId: 'vm' })
    },
  }
}

export const contextGone = (): CdpError =>
  new CdpError('command', 'Cannot find context with specified id', { chromeCode: -32000 })

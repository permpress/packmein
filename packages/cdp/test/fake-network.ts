import { CdpClient, RequestTable, type RequestTableOptions } from '../src/index.ts'
import { FakeConnection } from './fake-connection.ts'

/** A command's answer: the result, or Chrome's error reply with a message. */
export type Answer = { result: object } | { error: string }

/**
 * A fake Chrome that lets tests send network events by session. It answers each command with
 * `answer(...)`, which by default is `{}`.
 */
export async function startTable(
  options: RequestTableOptions = {},
  sessions = ['page'],
  answer: (
    method: string,
    params: object,
    sessionId: string | undefined,
  ) => Answer | Promise<Answer> = () => ({ result: {} }),
) {
  const connection = new FakeConnection()
  const client = new CdpClient(connection)
  connection.onWrite = () => {
    const { id, method, params, sessionId } = JSON.parse(connection.written.at(-1) as string) as {
      id: number
      method: string
      params: object
      sessionId?: string
    }
    Promise.resolve(answer(method, params, sessionId))
      .catch((error: unknown): Answer => ({ error: String(error) }))
      .then((reply) =>
        connection.receive(
          'error' in reply
            ? { id, error: { code: -32000, message: reply.error } }
            : { id, ...reply },
        ),
      )
  }
  const table = new RequestTable(client, options)
  for (const id of sessions) await table.watch(client.session(id))
  const emit = (sessionId: string, method: string, params: object) =>
    connection.receive({ method: `Network.${method}`, params, sessionId })
  const send = (sessionId: string, requestId: string, url: string, extra: object = {}) =>
    emit(sessionId, 'requestWillBeSent', {
      requestId,
      request: { url, method: 'GET' },
      frameId: 'main',
      type: 'Image',
      initiator: { type: 'parser' },
      ...extra,
    })
  const finish = (sessionId: string, requestId: string, encodedDataLength = 10) =>
    emit(sessionId, 'loadingFinished', { requestId, encodedDataLength })
  return { client, connection, table, emit, send, finish }
}

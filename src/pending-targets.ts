import { randomUUID } from 'node:crypto'

interface PendingTarget<TTarget> {
  readonly token: string
  readonly target: TTarget
}

export interface PendingTargetStore<TSession extends object, TTarget> {
  issue(session: TSession, callId: string, target: TTarget): string
  consume(session: TSession, callId: string, token: string): TTarget | undefined
  discard(session: TSession, callId: string): void
  clear(): void
  size(): number
}

export function createPendingTargetStore<TSession extends object, TTarget>(): PendingTargetStore<TSession, TTarget> {
  const sessions = new Map<TSession, Map<string, PendingTarget<TTarget>>>()
  let count = 0

  function callsFor(session: TSession, create = false): Map<string, PendingTarget<TTarget>> | undefined {
    let calls = sessions.get(session)
    if (calls === undefined && create) {
      calls = new Map()
      sessions.set(session, calls)
    }
    return calls
  }

  return Object.freeze({
    issue(session: TSession, callId: string, target: TTarget) {
      if (session === null || typeof session !== 'object') throw new Error('auto-review: pending target requires the exact live session')
      if (typeof callId !== 'string' || callId === '') throw new Error('auto-review: pending target requires callId')
      const calls = callsFor(session, true)
      if (calls === undefined) throw new Error('auto-review: pending target session bucket was not created')
      if (calls.has(callId)) throw new Error(`auto-review: duplicate pending target for call ${callId}`)
      const token = randomUUID()
      calls.set(callId, Object.freeze({ token, target }))
      count += 1
      return token
    },
    consume(session: TSession, callId: string, token: string) {
      const calls = callsFor(session)
      const pending = calls?.get(callId)
      if (pending === undefined || pending.token !== token) return undefined
      calls?.delete(callId)
      count -= 1
      if (calls?.size === 0) sessions.delete(session)
      return pending.target
    },
    discard(session: TSession, callId: string) {
      const calls = callsFor(session)
      if (calls?.delete(callId) === true) count -= 1
      if (calls?.size === 0) sessions.delete(session)
    },
    clear() {
      sessions.clear()
      count = 0
    },
    size() {
      return count
    },
  })
}

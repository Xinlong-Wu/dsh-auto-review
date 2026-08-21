interface PendingTarget<TTarget, TCorrelation extends object> {
  readonly target: TTarget
  readonly correlation: TCorrelation
}

export interface PendingTargetStore<TSession extends object, TTarget, TCorrelation extends object> {
  issue(session: TSession, callId: string, target: TTarget, correlation: TCorrelation): void
  consume(session: TSession, callId: string, correlation: TCorrelation): TTarget | undefined
  discard(session: TSession, callId: string): void
  clear(): void
  size(): number
}

export function createPendingTargetStore<TSession extends object, TTarget, TCorrelation extends object>(): PendingTargetStore<TSession, TTarget, TCorrelation> {
  const sessions = new Map<TSession, Map<string, PendingTarget<TTarget, TCorrelation>>>()
  let count = 0

  function callsFor(session: TSession, create = false): Map<string, PendingTarget<TTarget, TCorrelation>> | undefined {
    let calls = sessions.get(session)
    if (calls === undefined && create) {
      calls = new Map()
      sessions.set(session, calls)
    }
    return calls
  }

  return Object.freeze({
    issue(session: TSession, callId: string, target: TTarget, correlation: TCorrelation) {
      if (session === null || typeof session !== 'object') throw new Error('auto-review: pending target requires the exact live session')
      if (typeof callId !== 'string' || callId === '') throw new Error('auto-review: pending target requires callId')
      if (correlation === null || typeof correlation !== 'object') throw new Error('auto-review: pending target requires live correlation')
      const calls = callsFor(session, true)
      if (calls === undefined) throw new Error('auto-review: pending target session bucket was not created')
      if (calls.has(callId)) throw new Error(`auto-review: duplicate pending target for call ${callId}`)
      calls.set(callId, Object.freeze({ target, correlation }))
      count += 1
    },
    consume(session: TSession, callId: string, correlation: TCorrelation) {
      const calls = callsFor(session)
      const pending = calls?.get(callId)
      if (pending === undefined || pending.correlation !== correlation) return undefined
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

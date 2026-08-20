import { randomUUID } from 'node:crypto'

export function createPendingTargetStore() {
  const sessions = new Map()
  let count = 0

  function callsFor(session, create = false) {
    let calls = sessions.get(session)
    if (calls === undefined && create) {
      calls = new Map()
      sessions.set(session, calls)
    }
    return calls
  }

  return Object.freeze({
    issue(session, callId, target) {
      if (session === null || typeof session !== 'object') throw new Error('auto-review: pending target requires the exact live session')
      if (typeof callId !== 'string' || callId === '') throw new Error('auto-review: pending target requires callId')
      const calls = callsFor(session, true)
      if (calls.has(callId)) throw new Error(`auto-review: duplicate pending target for call ${callId}`)
      const token = randomUUID()
      calls.set(callId, Object.freeze({ token, target }))
      count += 1
      return token
    },
    consume(session, callId, token) {
      const calls = callsFor(session)
      const pending = calls?.get(callId)
      if (pending === undefined || pending.token !== token) return undefined
      calls.delete(callId)
      count -= 1
      if (calls.size === 0) sessions.delete(session)
      return pending.target
    },
    discard(session, callId) {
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

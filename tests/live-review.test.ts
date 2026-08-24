import { test } from 'vitest'
import assert from 'node:assert/strict'
import { LiveReviewHub } from '../src/live-review.js'

const start = (sessionId, reviewId, startedAt = 1) => ({
  kind: 'start', sessionId, data: {
    schemaVersion: 1, reviewId, callId: null, toolName: 'bash', targetKind: 'shell-execution',
    targetSummary: 'review action', trajectoryEnabled: false, startedAt,
  },
})
const status = (sessionId, reviewId) => ({
  kind: 'status', sessionId, data: {
    schemaVersion: 1, reviewId, phase: 'awaiting-manual-approval', changedAt: 2,
  },
})
const end = (sessionId, reviewId) => ({
  kind: 'end', sessionId, data: {
    schemaVersion: 1, reviewId, completedAt: 3, durationMs: 2, automatedOutcome: 'rejected',
    finalOutcome: 'allowed-once', decisionSource: 'manual-override', guardianStatus: 'denied',
    guardianReason: 'Explicit authorization is missing.', riskLevel: 'high', userAuthorization: 'unknown',
    failure: null, manualOverrideStatus: 'approved', auditPersisted: true, auditDisabled: false, auditFailure: null,
  },
})

test('live hub replays the latest completed review and isolates sessions', () => {
  const hub = new LiveReviewHub()
  hub.publish(start('s1', 'latest'))
  hub.publish(end('s1', 'latest'))
  hub.open('s1', 'shared-watcher')
  hub.open('s2', 'shared-watcher')
  assert.deepEqual(hub.poll('s2', 'shared-watcher'), { status: 'ready', updates: [] })
  assert.deepEqual(
    hub.poll('s1', 'shared-watcher').updates.map(update => [update.kind, update.data.reviewId]),
    [['start', 'latest'], ['end', 'latest']],
  )
  assert.deepEqual(hub.poll('s1', 'missing'), { status: 'missing', updates: [] })
})

test('new starts replace retained state and stale updates cannot reach watchers', () => {
  const hub = new LiveReviewHub()
  hub.publish(start('s1', 'r1', 1))
  hub.publish(status('s1', 'r1'))
  hub.publish(start('s1', 'r2', 2))
  hub.open('s1', 'watcher')
  hub.publish(end('s1', 'r1'))
  hub.publish(status('s1', 'r2'))
  assert.deepEqual(
    hub.poll('s1', 'watcher').updates.map(update => [update.kind, update.data.reviewId]),
    [['start', 'r2'], ['status', 'r2']],
  )
})

test('a mode-gated watcher can open without replaying retained state', () => {
  const hub = new LiveReviewHub()
  hub.publish(start('s1', 'r1'))
  hub.open('s1', 'watcher', false)
  assert.deepEqual(hub.poll('s1', 'watcher'), { status: 'ready', updates: [] })
})

test('closing and reopening a watcher preserves the latest review', () => {
  const hub = new LiveReviewHub()
  hub.publish(start('s1', 'r1'))
  hub.close('s1', 'watcher')
  hub.open('s1', 'watcher')
  assert.equal(hub.poll('s1', 'watcher').updates[0]?.data.reviewId, 'r1')
  hub.close('s1', 'watcher')
  hub.open('s1', 'watcher-2')
  assert.equal(hub.poll('s1', 'watcher-2').updates[0]?.data.reviewId, 'r1')
})

test('audit restoration never overwrites newer in-memory state', () => {
  const hub = new LiveReviewHub()
  assert.equal(hub.restore([start('s1', 'persisted', 1), end('s1', 'persisted')]), true)
  hub.publish(start('s1', 'live', 2))
  assert.equal(hub.restore([start('s1', 'older', 1), end('s1', 'older')]), false)
  hub.open('s1', 'watcher')
  assert.deepEqual(hub.poll('s1', 'watcher').updates.map(update => update.data.reviewId), ['live'])
})

test('live hub bounds retained session snapshots with oldest-first eviction', () => {
  let now = 1_000
  const hub = new LiveReviewHub(() => now)
  for (let index = 0; index < 65; index += 1) {
    hub.publish(start(`s${index}`, `r${index}`, index + 1))
    now += 1
  }
  assert.equal(hub.hasState('s0'), false)
  assert.equal(hub.hasState('s64'), true)
})

test('live hub bounds queues, expires stale watchers, and closes idempotently', () => {
  let now = 1_000
  const hub = new LiveReviewHub(() => now)
  hub.open('s1', 'w1')
  for (let index = 0; index < 20; index++) hub.publish(start('s1', `r${index}`, index + 1))
  const updates = hub.poll('s1', 'w1').updates
  assert.equal(updates.length, 16)
  assert.equal(updates[0]?.data.reviewId, 'r4')
  hub.close('s1', 'w1')
  hub.close('s1', 'w1')
  assert.deepEqual(hub.poll('s1', 'w1'), { status: 'missing', updates: [] })

  hub.open('s1', 'w2')
  now += 120_001
  assert.deepEqual(hub.poll('s1', 'w2'), { status: 'missing', updates: [] })
})

test('live hub rejects empty and oversized identifiers', () => {
  const hub = new LiveReviewHub()
  assert.throws(() => hub.open('', 'watcher'), /sessionId is invalid/)
  assert.throws(() => hub.open('session', 'x'.repeat(257)), /watcherId is invalid/)
})

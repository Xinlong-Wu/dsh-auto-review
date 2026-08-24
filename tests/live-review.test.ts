import { test } from 'vitest'
import assert from 'node:assert/strict'
import { LiveReviewHub } from '../src/live-review.js'

const start = (sessionId, reviewId) => ({
  kind: 'start', sessionId, data: {
    schemaVersion: 1, reviewId, callId: null, toolName: 'bash', targetKind: 'shell-execution',
    targetSummary: 'review action', trajectoryEnabled: false, startedAt: 1,
  },
})

test('live hub delivers only updates published after watcher open and isolates sessions', () => {
  const hub = new LiveReviewHub()
  hub.publish(start('s1', 'before'))
  hub.open('s1', 'shared-watcher')
  hub.open('s2', 'shared-watcher')
  assert.deepEqual(hub.poll('s1', 'shared-watcher'), { status: 'ready', updates: [] })
  hub.publish(start('s1', 'after'))
  assert.deepEqual(hub.poll('s2', 'shared-watcher'), { status: 'ready', updates: [] })
  assert.deepEqual(hub.poll('s1', 'shared-watcher').updates.map(update => update.data.reviewId), ['after'])
  assert.deepEqual(hub.poll('s1', 'missing'), { status: 'missing', updates: [] })
})

test('live hub bounds queues, expires stale watchers, and closes idempotently', () => {
  let now = 1_000
  const hub = new LiveReviewHub(() => now)
  hub.open('s1', 'w1')
  for (let index = 0; index < 20; index++) hub.publish(start('s1', `r${index}`))
  const updates = hub.poll('s1', 'w1').updates
  assert.equal(updates.length, 16)
  assert.equal(updates[0].data.reviewId, 'r4')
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

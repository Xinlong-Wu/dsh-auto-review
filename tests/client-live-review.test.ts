import { test } from 'vitest'
import assert from 'node:assert/strict'
import { applyLiveUpdate, isAutoReviewMode } from '../src/client/LiveAutoReviewCard.js'

const start = (reviewId, startedAt = 1) => ({
  kind: 'start', sessionId: 's', data: {
    schemaVersion: 1, reviewId, callId: null, toolName: 'bash', targetKind: 'shell-execution',
    targetSummary: `review ${reviewId}`, startedAt,
  },
})
const status = reviewId => ({
  kind: 'status', sessionId: 's', data: { schemaVersion: 1, reviewId, phase: 'awaiting-manual-approval', changedAt: 2 },
})
const end = reviewId => ({
  kind: 'end', sessionId: 's', data: {
    schemaVersion: 1, reviewId, completedAt: 3, durationMs: 2, automatedOutcome: 'rejected',
    finalOutcome: 'allowed-once', decisionSource: 'manual-override', guardianStatus: 'denied',
    guardianReason: 'Explicit authorization is missing.', riskLevel: 'high', userAuthorization: 'unknown',
    failure: null, manualOverrideStatus: 'approved', auditPersisted: true, auditDisabled: false, auditFailure: null,
  },
})

test('live card is visible only for the current Auto Review permission preset', () => {
  assert.equal(isAutoReviewMode(undefined), false)
  assert.equal(isAutoReviewMode({ currentValue: 'workspace-write', options: [] }), false)
  assert.equal(isAutoReviewMode({ currentValue: 'auto-review', options: [] }), true)
})

test('live Client state follows the complete lifecycle', () => {
  let state = applyLiveUpdate(null, start('r1'))
  assert.equal(state.phase, 'reviewing')
  state = applyLiveUpdate(state, status('r1'))
  assert.equal(state.phase, 'awaiting-manual-approval')
  state = applyLiveUpdate(state, end('r1'))
  assert.equal(state.phase, 'completed')
  assert.equal(state.end.guardianReason, 'Explicit authorization is missing.')
})

test('a newer start replaces the card and stale updates cannot overwrite it', () => {
  let state = applyLiveUpdate(null, start('r1', 1))
  state = applyLiveUpdate(state, start('r2', 2))
  assert.equal(state.start.reviewId, 'r2')
  assert.equal(applyLiveUpdate(state, status('r1')), state)
  assert.equal(applyLiveUpdate(state, end('r1')), state)
  assert.equal(applyLiveUpdate(state, end('r2')).phase, 'completed')
})

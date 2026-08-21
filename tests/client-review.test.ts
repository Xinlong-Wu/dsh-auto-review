import { test } from 'vitest'
import assert from 'node:assert/strict'
import { autoReviewChatDefinition, autoReviewTrajectoryDefinition } from '../src/client/review.js'

function event(type, seq, data) {
  return { type, seq, time: data.startedAt ?? data.changedAt ?? data.completedAt, data }
}

const start = event('auto-review/start', 10, {
  schemaVersion: 1,
  reviewId: 'review-1',
  callId: 'call-1',
  toolName: 'bash',
  targetKind: 'shell-execution',
  targetSummary: 'run workspace formatter',
  startedAt: 1_000,
})
const status = event('auto-review/status', 11, {
  schemaVersion: 1,
  reviewId: 'review-1',
  phase: 'awaiting-manual-approval',
  changedAt: 1_200,
})
const end = event('auto-review/end', 12, {
  schemaVersion: 1,
  reviewId: 'review-1',
  completedAt: 1_750,
  durationMs: 750,
  automatedOutcome: 'rejected',
  finalOutcome: 'allowed-once',
  decisionSource: 'manual-override',
  guardianStatus: 'denied',
  riskLevel: 'high',
  userAuthorization: 'unknown',
  failure: null,
  manualOverrideStatus: 'approved',
  auditPersisted: true,
  auditDisabled: false,
  auditFailure: null,
})

function context(kind, state, updateEvents = []) {
  return {
    key: `${kind}:review-1`,
    kind,
    id: 'review-1',
    state,
    start: { event: start, location: { kind: 'unresolved' } },
    updates: updateEvents.map(item => ({ event: item, location: { kind: 'unresolved' } })),
  }
}

test('review definitions correlate one lifecycle into stable Chat and Trajectory nodes', () => {
  assert.deepEqual(autoReviewChatDefinition.match(start), { id: 'review-1', role: 'start' })
  assert.deepEqual(autoReviewChatDefinition.match(status), { id: 'review-1', role: 'update' })
  let state = autoReviewChatDefinition.start(context('auto-review-chat', undefined), { event: start, location: { kind: 'unresolved' } })
  state = autoReviewChatDefinition.update(context('auto-review-chat', state), { event: status, location: { kind: 'unresolved' } })
  assert.equal(state.phase, 'awaiting-manual-approval')

  const runningChat = autoReviewChatDefinition.buildViewNode(context('auto-review-chat', state, [status]))
  assert.equal(runningChat.kind, 'auto-review')
  assert.equal(runningChat.data.start.targetSummary, 'run workspace formatter')

  const runningTrajectory = autoReviewTrajectoryDefinition.buildViewNode(context('auto-review-trajectory', state, [status]))
  assert.equal(runningTrajectory.target, 'trajectory')
  assert.equal(runningTrajectory.data.root.name, 'Guardian Review')
  assert.equal('kind' in runningTrajectory.data.root, false)

  state = autoReviewChatDefinition.update(context('auto-review-chat', state), { event: end, location: { kind: 'unresolved' } })
  const finalTrajectory = autoReviewTrajectoryDefinition.buildViewNode(context('auto-review-trajectory', state, [status, end]))
  assert.equal(finalTrajectory.data.root.kind, 'tool-result')
  assert.equal(finalTrajectory.data.root.callTime, 1_000)
  assert.equal(finalTrajectory.data.root.time - finalTrajectory.data.root.callTime, 750)
  assert.equal(finalTrajectory.data.root.isError, false)
})

test('review projections contain only bounded summary and enum metadata', () => {
  let state = autoReviewChatDefinition.start(context('auto-review-chat', undefined), { event: start, location: { kind: 'unresolved' } })
  state = autoReviewChatDefinition.update(context('auto-review-chat', state), { event: end, location: { kind: 'unresolved' } })
  const chat = autoReviewChatDefinition.buildViewNode(context('auto-review-chat', state, [end]))
  const trajectory = autoReviewTrajectoryDefinition.buildViewNode(context('auto-review-trajectory', state, [end]))
  const serialized = JSON.stringify({ chat, trajectory })
  assert.doesNotMatch(serialized, /arguments|rationale|credential|secret/i)
  assert.match(serialized, /run workspace formatter/)
  assert.match(serialized, /manual-override/)
})

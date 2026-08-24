import { test } from 'vitest'
import assert from 'node:assert/strict'
import {
  autoReviewFallbackChatDefinition,
  autoReviewNativeChatDefinition,
  autoReviewTrajectoryDefinition,
  setNativeAutoReviewChatEnabled,
} from '../src/client/review.js'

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
  trajectoryEnabled: true,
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
  guardianReason: 'Explicit authorization does not cover this high-risk action.',
  riskLevel: 'high',
  userAuthorization: 'unknown',
  failure: null,
  manualOverrideStatus: 'approved',
  auditPersisted: true,
  auditDisabled: false,
  auditFailure: null,
})

function context(kind, state, updateEvents = [], startEvent = start) {
  return {
    key: `${kind}:review-1`,
    kind,
    id: 'review-1',
    state,
    start: { event: startEvent, location: { kind: 'unresolved' } },
    matches: [startEvent, ...updateEvents].map(item => ({ event: item, location: { kind: 'unresolved' } })),
  }
}

function startState(definition, startEvent = start) {
  return definition.start(context(definition.kind, undefined, [], startEvent), { event: startEvent, location: { kind: 'unresolved' } })
}

test('review definitions correlate one lifecycle into stable native Chat and optional Trajectory tools', () => {
  assert.deepEqual(autoReviewNativeChatDefinition.match(start), { id: 'review-1', role: 'start' })
  assert.deepEqual(autoReviewNativeChatDefinition.match(status), { id: 'review-1', role: 'update' })
  let state = startState(autoReviewNativeChatDefinition)
  state = autoReviewNativeChatDefinition.update(context(autoReviewNativeChatDefinition.kind, state), { event: status, location: { kind: 'unresolved' } })
  assert.equal(state.phase, 'awaiting-manual-approval')

  setNativeAutoReviewChatEnabled(true)
  const runningChat = autoReviewNativeChatDefinition.buildViewNode(context(autoReviewNativeChatDefinition.kind, state, [status]))
  assert.equal(runningChat.kind, 'tool-call')
  assert.equal(runningChat.data.root.name, 'auto_review')
  assert.match(runningChat.data.root.argsRaw, /run workspace formatter/)

  assert.equal(autoReviewFallbackChatDefinition.buildViewNode(context(autoReviewFallbackChatDefinition.kind, state, [status])), null)
  setNativeAutoReviewChatEnabled(false)
  const fallbackChat = autoReviewFallbackChatDefinition.buildViewNode(context(autoReviewFallbackChatDefinition.kind, state, [status]))
  assert.equal(fallbackChat.kind, 'auto-review')
  setNativeAutoReviewChatEnabled(true)
  assert.equal(fallbackChat.data.start.targetSummary, 'run workspace formatter')

  const runningTrajectory = autoReviewTrajectoryDefinition.buildViewNode(context(autoReviewTrajectoryDefinition.kind, state, [status]))
  assert.equal(runningTrajectory.target, 'trajectory')
  assert.equal(runningTrajectory.data.root.name, 'auto_review')
  assert.equal(runningTrajectory.data.root.callId, runningChat.data.root.callId)
  assert.equal('kind' in runningTrajectory.data.root, false)

  state = autoReviewNativeChatDefinition.update(context(autoReviewNativeChatDefinition.kind, state), { event: end, location: { kind: 'unresolved' } })
  const finalChat = autoReviewNativeChatDefinition.buildViewNode(context(autoReviewNativeChatDefinition.kind, state, [status, end]))
  const finalTrajectory = autoReviewTrajectoryDefinition.buildViewNode(context(autoReviewTrajectoryDefinition.kind, state, [status, end]))
  assert.equal(finalTrajectory.data.root.kind, 'tool-result')
  assert.equal(finalTrajectory.data.root.callId, finalChat.data.root.callId)
  assert.equal(finalTrajectory.data.root.callTime, 1_000)
  assert.equal(finalTrajectory.data.root.time - finalTrajectory.data.root.callTime, 750)
  assert.equal(finalTrajectory.data.root.isError, false)
  setNativeAutoReviewChatEnabled(false)
})

test('Trajectory contribution is absent by default and requires an explicit per-review opt-in', () => {
  for (const trajectoryEnabled of [undefined, false]) {
    const disabledStart = event('auto-review/start', 20, { ...start.data, reviewId: `disabled-${String(trajectoryEnabled)}`, trajectoryEnabled })
    const state = startState(autoReviewTrajectoryDefinition, disabledStart)
    assert.equal(autoReviewTrajectoryDefinition.buildViewNode(context(autoReviewTrajectoryDefinition.kind, state, [], disabledStart)), null)
  }
})

test('review projections contain bounded summary, safe reason, and enum metadata', () => {
  setNativeAutoReviewChatEnabled(true)
  let state = startState(autoReviewNativeChatDefinition)
  state = autoReviewNativeChatDefinition.update(context(autoReviewNativeChatDefinition.kind, state), { event: end, location: { kind: 'unresolved' } })
  const chat = autoReviewNativeChatDefinition.buildViewNode(context(autoReviewNativeChatDefinition.kind, state, [end]))
  const trajectory = autoReviewTrajectoryDefinition.buildViewNode(context(autoReviewTrajectoryDefinition.kind, state, [end]))
  const serialized = JSON.stringify({ chat, trajectory })
  assert.doesNotMatch(serialized, /arguments|rationale|credential|secret/i)
  assert.match(serialized, /run workspace formatter/)
  assert.match(serialized, /Reason: Explicit authorization does not cover this high-risk action\./)
  assert.doesNotMatch(serialized, /Status:/)
  assert.match(serialized, /Manual approval/)
  setNativeAutoReviewChatEnabled(false)
})

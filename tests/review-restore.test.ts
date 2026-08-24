import { test } from 'vitest'
import assert from 'node:assert/strict'
import { restoreAuditUpdates } from '../src/review-restore.js'

function auditRecord(overrides = {}) {
  return {
    schemaVersion: 1,
    type: 'auto-review/final',
    reviewId: 'r1',
    sessionId: 's1',
    callId: 'c1',
    toolName: 'bash',
    target: { kind: 'shell-execution', summary: 'run tests', argumentsBytes: 9, argumentsSha256: 'hash' },
    startedAt: 10,
    completedAt: 20,
    durationMs: 10,
    guardian: {
      status: 'denied', riskLevel: 'high', userAuthorization: 'unknown',
      rationale: 'Authorization: secret-token  https://example.test/?token=secret', failure: null,
    },
    manualOverride: { requested: true, outcome: 'approved' },
    finalOutcome: 'allowed-once',
    decisionSource: 'manual-override',
    ...overrides,
  }
}

test('persisted audit records restore one redacted completed-card snapshot', () => {
  const updates = restoreAuditUpdates(auditRecord())
  assert.deepEqual(updates?.map(update => update.kind), ['start', 'end'])
  assert.equal(updates?.[0]?.sessionId, 's1')
  assert.equal(updates?.[1]?.data.auditPersisted, true)
  assert.equal(updates?.[1]?.data.guardianReason, 'Authorization: [redacted] https://example.test/?token=[redacted]')
})

test('unsupported or incomplete audit records do not produce a UI snapshot', () => {
  assert.equal(restoreAuditUpdates(auditRecord({ guardian: { status: 'denied' } })), undefined)
  assert.equal(restoreAuditUpdates(auditRecord({ sessionId: '' })), undefined)
})

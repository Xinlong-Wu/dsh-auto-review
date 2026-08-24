import type { AuditFinalRecord } from './audit.js'
import { guardianReasonSummary } from './events.js'
import type { LiveReviewUpdate } from './live-contract.js'

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function nullableString(value: unknown): string | null | undefined {
  return value === null || typeof value === 'string' ? value : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

export function restoreAuditUpdates(value: AuditFinalRecord): readonly LiveReviewUpdate[] | undefined {
  const target = record(value.target)
  const guardian = record(value.guardian)
  const manualOverride = record(value.manualOverride)
  const reviewId = typeof value.reviewId === 'string' ? value.reviewId : undefined
  const sessionId = typeof value.sessionId === 'string' ? value.sessionId : undefined
  const callId = nullableString(value.callId)
  const toolName = typeof value.toolName === 'string' ? value.toolName : undefined
  const targetKind = typeof target?.kind === 'string' ? target.kind : undefined
  const targetSummary = typeof target?.summary === 'string' ? target.summary : undefined
  const startedAt = finiteNumber(value.startedAt)
  const completedAt = finiteNumber(value.completedAt)
  const durationMs = finiteNumber(value.durationMs)
  const guardianStatus = typeof guardian?.status === 'string' ? guardian.status : undefined
  const guardianReason = nullableString(guardian?.rationale)
  const riskLevel = nullableString(guardian?.riskLevel)
  const userAuthorization = nullableString(guardian?.userAuthorization)
  const failure = nullableString(guardian?.failure)
  const manualOverrideStatus = typeof manualOverride?.outcome === 'string' ? manualOverride.outcome : undefined
  const finalOutcome = typeof value.finalOutcome === 'string' ? value.finalOutcome : undefined
  const decisionSource = typeof value.decisionSource === 'string' ? value.decisionSource : undefined
  if (reviewId === undefined || reviewId.trim() === ''
    || sessionId === undefined || sessionId.trim() === ''
    || callId === undefined || toolName === undefined || targetKind === undefined || targetSummary === undefined
    || startedAt === undefined || completedAt === undefined || durationMs === undefined
    || guardianStatus === undefined || guardianReason === undefined || riskLevel === undefined
    || userAuthorization === undefined || failure === undefined || manualOverrideStatus === undefined
    || finalOutcome === undefined || decisionSource === undefined) return undefined
  const automatedOutcome = guardianStatus === 'approved'
    ? 'allowed-once'
    : guardianStatus === 'denied'
      ? 'rejected'
      : guardianStatus === 'aborted'
        ? 'cancelled'
        : 'unavailable'
  return Object.freeze([
    Object.freeze({
      kind: 'start' as const,
      sessionId,
      data: Object.freeze({
        schemaVersion: 1 as const,
        reviewId,
        callId,
        toolName,
        targetKind,
        targetSummary: targetSummary.replace(/\s+/gu, ' ').trim().slice(0, 180),
        startedAt,
      }),
    }),
    Object.freeze({
      kind: 'end' as const,
      sessionId,
      data: Object.freeze({
        schemaVersion: 1 as const,
        reviewId,
        completedAt,
        durationMs,
        automatedOutcome,
        finalOutcome,
        decisionSource,
        guardianStatus,
        guardianReason: guardianReasonSummary(guardianReason),
        riskLevel,
        userAuthorization,
        failure,
        manualOverrideStatus,
        auditPersisted: true,
        auditDisabled: false,
        auditFailure: null,
      }),
    }),
  ])
}

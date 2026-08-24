import { randomUUID } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { buildEvidence } from './evidence.js'
import type { EvidenceRequest, EvidenceSession } from './evidence.js'
import { reviewEvidence } from './reviewer.js'
import type { GuardianResult, LlmLike } from './reviewer.js'
import { requestManualOverride } from './override.js'
import type { ManualOverrideResult } from './override.js'
import { auditTarget } from './targets.js'
import type { ReviewTarget, SandboxPolicyLike } from './targets.js'
import type { AuditAppendResult, AuditFinalRecord, AuditWriter } from './audit.js'
import type { ResolvedConfig } from './config.js'
import {
  AUTO_REVIEW_COMPLETED,
  AUTO_REVIEW_STARTED,
  emitObserved,
  guardianReasonSummary,
} from './events.js'
import type { AutoReviewEndData, AutoReviewStartData, AutoReviewStatusData } from './events.js'
import { deepFreeze } from './freeze.js'
import type { LiveReviewPublisher } from './live-review.js'
import type { LiveReviewUpdate } from './live-contract.js'

export type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'

export interface GuardianView {
  readonly status: string
  readonly riskLevel: string | null
  readonly userAuthorization: string | null
  readonly rationale: string | null
  readonly policyReason: string | null
  readonly failure: string | null
  readonly provider: string | null
  readonly model: string | null
}

interface ReviewRequest extends EvidenceRequest {
  readonly agent: Agent
  readonly signal?: AbortSignal
}

interface ReviewContext {
  readonly llm: LlmLike
  readonly sandboxPolicy: { resolve(input: { session: EvidenceSession }): SandboxPolicyLike }
  readonly events?: { dispatch?: (mode: 'emit', args: [string, unknown]) => Array<(payload: unknown) => unknown> }
  readonly logger?: { warn?: (message: string) => void }
}

type ManualState = ManualOverrideResult | Readonly<{ requested: false; outcome: 'not-needed' }>
type AuditStatus = AuditAppendResult | Readonly<{ persisted: false; disabled: false; path: null }>

function publishLive(ctx: ReviewContext, live: LiveReviewPublisher, update: LiveReviewUpdate): void {
  try {
    live.publish(update)
  } catch (error: unknown) {
    ctx.logger?.warn?.(`auto-review live UI update failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export interface OrchestrationResult {
  readonly approvalOutcome: ApprovalOutcome
  readonly guardian: GuardianView
  readonly manualOverride: ManualState
  readonly record: AuditFinalRecord
  readonly audit: AuditStatus
  readonly auditFailure?: string
}

function guardianView(result: GuardianResult): GuardianView {
  return Object.freeze({
    status: result.status,
    riskLevel: result.decision?.risk_level ?? null,
    userAuthorization: result.decision?.user_authorization ?? null,
    rationale: result.decision?.rationale ?? null,
    policyReason: result.decision?.reason ?? null,
    failure: result.failure ?? null,
    provider: result.route?.provider ?? null,
    model: result.route?.model ?? null,
  })
}

function automatedOutcome(status: string): ApprovalOutcome {
  if (status === 'approved') return 'allowed-once'
  if (status === 'denied') return 'rejected'
  if (status === 'aborted') return 'cancelled'
  return 'unavailable'
}

function decisionSource(guardian: GuardianView, manualOverride: ManualState): 'manual-override' | 'automated' | 'failure' {
  if (manualOverride.outcome === 'approved') return 'manual-override'
  if (guardian.status === 'approved' || guardian.status === 'denied') return 'automated'
  return 'failure'
}

export async function orchestrateReview(input: {
  ctx: ReviewContext
  request: ReviewRequest
  requestApproval: () => Promise<ApprovalOutcome>
  target: ReviewTarget
  config: ResolvedConfig
  lifecycleSignal: AbortSignal
  audit: AuditWriter
  live: LiveReviewPublisher
}): Promise<OrchestrationResult> {
  const { ctx, request, requestApproval, target, config, lifecycleSignal, audit, live } = input
  const reviewId = randomUUID()
  const startedAt = Date.now()
  const startData: AutoReviewStartData = deepFreeze({
    schemaVersion: 1,
    reviewId,
    callId: request.callId ?? null,
    toolName: request.toolName,
    targetKind: target.kind,
    targetSummary: target.summary.replace(/\s+/gu, ' ').trim().slice(0, 180),
    trajectoryEnabled: config.trajectoryEnabled,
    startedAt,
  })
  // TODO(dsh-session-events): Restore this durable lifecycle write when DSH exposes a supported
  // third-party log-only event API that persists `ignorable: true` end-to-end.
  // request.agent.session.append(AUTO_REVIEW_START_EVENT, startData)
  publishLive(ctx, live, { kind: 'start', sessionId: request.agent.session.id, data: startData })
  emitObserved(ctx, AUTO_REVIEW_STARTED, { ...startData, sessionId: request.agent.session.id })

  let automated: GuardianResult
  try {
    const evidence = buildEvidence({ session: request.agent.session, request, target, sandboxPolicy: ctx.sandboxPolicy, config })
    automated = await reviewEvidence({
      llm: ctx.llm,
      session: request.agent.session,
      requestSignal: request.signal,
      lifecycleSignal,
      evidence,
      config,
    })
    if (target.kind === 'extension-permission' && target.hasExactCall !== true && automated.status === 'approved') {
      automated = { ...automated, status: 'denied', failure: 'missing-exact-action' }
    }
  } catch (error: unknown) {
    automated = {
      status: request.signal?.aborted || lifecycleSignal.aborted ? 'aborted' : 'failed',
      failure: request.signal?.aborted ? 'request-cancelled' : lifecycleSignal.aborted ? 'plugin-disposed' : 'invalid-review-evidence',
      error: error instanceof Error ? error.message : String(error),
    }
  }

  const guardian = guardianView(automated)
  let manualOverride: ManualState = Object.freeze({ requested: false, outcome: 'not-needed' })
  let candidateOutcome = automatedOutcome(guardian.status)
  if (candidateOutcome === 'rejected' || candidateOutcome === 'unavailable') {
    manualOverride = await requestManualOverride({
      requestApproval,
      requestSignal: request.signal,
      lifecycleSignal,
      target,
      guardian,
      config,
      onAwaitingApproval: () => {
        const statusData: AutoReviewStatusData = deepFreeze({
          schemaVersion: 1,
          reviewId,
          phase: 'awaiting-manual-approval',
          changedAt: Date.now(),
        })
        // TODO(dsh-session-events): Restore after DSH can persist ignorable third-party log-only events.
        // request.agent.session.append(AUTO_REVIEW_STATUS_EVENT, statusData)
        publishLive(ctx, live, { kind: 'status', sessionId: request.agent.session.id, data: statusData })
      },
    })
    if (manualOverride.outcome === 'approved') candidateOutcome = 'allowed-once'
    else if (manualOverride.outcome === 'cancelled') candidateOutcome = 'cancelled'
  }
  if (request.signal?.aborted || lifecycleSignal.aborted) candidateOutcome = 'cancelled'

  const completedAt = Date.now()
  const initialDecisionSource = decisionSource(guardian, manualOverride)
  const record: AuditFinalRecord = deepFreeze({
    schemaVersion: 1,
    type: 'auto-review/final',
    reviewId,
    sessionId: request.agent.session.id,
    callId: request.callId ?? null,
    toolName: request.toolName,
    target: auditTarget(target, config.auditDetail),
    startedAt,
    completedAt,
    durationMs: completedAt - startedAt,
    guardian,
    manualOverride,
    finalOutcome: candidateOutcome,
    decisionSource: initialDecisionSource,
  })

  let auditResult: AuditStatus
  let auditFailure: string | undefined
  try {
    auditResult = await audit.append(record, config)
  } catch (error: unknown) {
    auditFailure = error instanceof Error ? error.message : String(error)
    auditResult = Object.freeze({ persisted: false, disabled: false, path: null })
  }
  const finalOutcome: ApprovalOutcome = auditFailure !== undefined && candidateOutcome === 'allowed-once' ? 'unavailable' : candidateOutcome
  const finalDecisionSource = finalOutcome === candidateOutcome ? initialDecisionSource : 'failure'
  const completedRecord: AuditFinalRecord = finalOutcome === record.finalOutcome
    ? record
    : deepFreeze({ ...record, finalOutcome, decisionSource: finalDecisionSource })
  const endedAt = Date.now()

  const endData: AutoReviewEndData = deepFreeze({
    schemaVersion: 1,
    reviewId,
    completedAt: endedAt,
    durationMs: endedAt - startedAt,
    automatedOutcome: automatedOutcome(guardian.status),
    finalOutcome,
    decisionSource: finalDecisionSource,
    guardianStatus: guardian.status,
    guardianReason: guardianReasonSummary(guardian.rationale),
    riskLevel: guardian.riskLevel,
    userAuthorization: guardian.userAuthorization,
    failure: guardian.failure,
    manualOverrideStatus: manualOverride.outcome,
    auditPersisted: auditResult.persisted,
    auditDisabled: auditResult.disabled,
    auditFailure: auditFailure === undefined ? null : 'audit-write-failed',
  })
  // TODO(dsh-session-events): Restore this guarded durable end write when DSH supports
  // ignorable third-party log-only events across persistence and replay.
  // try {
  //   request.agent.session.append(AUTO_REVIEW_END_EVENT, endData)
  // } catch (error: unknown) {
  //   ctx.logger?.warn?.(`auto-review session end event failed: ${error instanceof Error ? error.message : String(error)}`)
  // }
  publishLive(ctx, live, { kind: 'end', sessionId: request.agent.session.id, data: endData })
  emitObserved(ctx, AUTO_REVIEW_COMPLETED, { ...startData, ...endData, sessionId: request.agent.session.id })
  return Object.freeze({ approvalOutcome: finalOutcome, guardian, manualOverride, record: completedRecord, audit: auditResult, auditFailure })
}

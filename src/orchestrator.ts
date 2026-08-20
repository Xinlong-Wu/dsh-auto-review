import { randomUUID } from 'node:crypto'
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
import { AUTO_REVIEW_COMPLETED, AUTO_REVIEW_STARTED, emitObserved } from './events.js'
import { deepFreeze } from './freeze.js'

export type ApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
export interface GuardianView {
  readonly status: string; readonly riskLevel: string | null; readonly userAuthorization: string | null
  readonly rationale: string | null; readonly policyReason: string | null; readonly failure: string | null
  readonly provider: string | null; readonly model: string | null
}
interface ReviewRequest extends EvidenceRequest { readonly agent: { readonly session: EvidenceSession }; readonly signal?: AbortSignal }
interface ReviewContext {
  readonly llm: LlmLike
  readonly sandboxPolicy: { resolve(input: { session: EvidenceSession }): SandboxPolicyLike }
  readonly events?: { dispatch?: (mode: 'emit', args: readonly [string, unknown]) => Array<(payload: unknown) => unknown> }
  readonly logger?: { warn?: (message: string) => void }
}
interface UserQuestionsLike { ask(input: { agent: unknown; signal: AbortSignal; questions: readonly Record<string, unknown>[] }): Promise<{ answers: readonly { id: string; selected: readonly string[]; custom?: string }[] }> }
type ManualState = ManualOverrideResult | Readonly<{ requested: false; outcome: 'not-needed' }>
type AuditStatus = AuditAppendResult | Readonly<{ persisted: false; disabled: false; path: null }>
export interface OrchestrationResult {
  readonly approvalOutcome: ApprovalOutcome; readonly guardian: GuardianView; readonly manualOverride: ManualState
  readonly record: AuditFinalRecord; readonly audit: AuditStatus; readonly auditFailure?: string
}
function guardianView(result: GuardianResult): GuardianView {
  return Object.freeze({
    status: result.status, riskLevel: result.decision?.risk_level ?? null,
    userAuthorization: result.decision?.user_authorization ?? null, rationale: result.decision?.rationale ?? null,
    policyReason: result.decision?.reason ?? null, failure: result.failure ?? null,
    provider: result.route?.provider ?? null, model: result.route?.model ?? null,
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
  ctx: ReviewContext; request: ReviewRequest; target: ReviewTarget; config: ResolvedConfig
  lifecycleSignal: AbortSignal; audit: AuditWriter; userQuestions?: UserQuestionsLike
}): Promise<OrchestrationResult> {
  const { ctx, request, target, config, lifecycleSignal, audit, userQuestions } = input
  const reviewId = randomUUID(); const startedAt = Date.now()
  const started = deepFreeze({ reviewId, sessionId: request.agent.session.id, callId: request.callId ?? null,
    toolName: request.toolName, targetKind: target.kind, targetSummary: target.summary, startedAt })
  emitObserved(ctx, AUTO_REVIEW_STARTED, started)
  let automated: GuardianResult
  try {
    const evidence = buildEvidence({ session: request.agent.session, request, target, sandboxPolicy: ctx.sandboxPolicy, config })
    automated = await reviewEvidence({ llm: ctx.llm, session: request.agent.session, requestSignal: request.signal, lifecycleSignal, evidence, config })
    if (target.kind === 'extension-permission' && target.hasExactCall !== true && automated.status === 'approved') {
      automated = { ...automated, status: 'denied', failure: 'missing-exact-action' }
    }
  } catch (error: unknown) {
    automated = { status: request.signal?.aborted || lifecycleSignal.aborted ? 'aborted' : 'failed',
      failure: request.signal?.aborted ? 'request-cancelled' : lifecycleSignal.aborted ? 'plugin-disposed' : 'invalid-review-evidence',
      error: error instanceof Error ? error.message : String(error) }
  }
  const guardian = guardianView(automated)
  let manualOverride: ManualState = Object.freeze({ requested: false, outcome: 'not-needed' })
  let candidateOutcome = automatedOutcome(guardian.status)
  if (candidateOutcome === 'rejected' || candidateOutcome === 'unavailable') {
    manualOverride = await requestManualOverride({ service: userQuestions, request, lifecycleSignal, reviewId, target, guardian, config })
    if (manualOverride.outcome === 'approved') candidateOutcome = 'allowed-once'
    else if (manualOverride.outcome === 'cancelled') candidateOutcome = 'cancelled'
  }
  if (request.signal?.aborted || lifecycleSignal.aborted) candidateOutcome = 'cancelled'
  const completedAt = Date.now()
  const record: AuditFinalRecord = deepFreeze({
    schemaVersion: 1, type: 'auto-review/final', reviewId, sessionId: request.agent.session.id, callId: request.callId ?? null,
    toolName: request.toolName, target: auditTarget(target, config.auditDetail), startedAt, completedAt,
    durationMs: completedAt - startedAt, guardian, manualOverride, finalOutcome: candidateOutcome,
    decisionSource: decisionSource(guardian, manualOverride),
  })
  let auditResult: AuditStatus; let auditFailure: string | undefined
  try { auditResult = await audit.append(record, config) } catch (error: unknown) {
    auditFailure = error instanceof Error ? error.message : String(error)
    auditResult = Object.freeze({ persisted: false, disabled: false, path: null })
  }
  const finalOutcome: ApprovalOutcome = auditFailure !== undefined && candidateOutcome === 'allowed-once' ? 'unavailable' : candidateOutcome
  const completedRecord: AuditFinalRecord = finalOutcome === record.finalOutcome ? record : deepFreeze({ ...record, finalOutcome, decisionSource: 'failure' })
  const completed = deepFreeze({
    reviewId, sessionId: request.agent.session.id, callId: request.callId ?? null, toolName: request.toolName,
    targetKind: target.kind, targetSummary: target.summary, startedAt, completedAt, durationMs: completedAt - startedAt,
    automatedOutcome: automatedOutcome(guardian.status), finalOutcome, decisionSource: completedRecord.decisionSource,
    riskLevel: guardian.riskLevel, userAuthorization: guardian.userAuthorization, failure: guardian.failure,
    manualOverrideStatus: manualOverride.outcome, auditPersisted: auditResult.persisted, auditDisabled: auditResult.disabled,
    auditFailure: auditFailure === undefined ? null : 'audit-write-failed',
  })
  emitObserved(ctx, AUTO_REVIEW_COMPLETED, completed)
  return Object.freeze({ approvalOutcome: finalOutcome, guardian, manualOverride, record: completedRecord, audit: auditResult, auditFailure })
}

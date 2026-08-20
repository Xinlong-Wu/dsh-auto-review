import type { ManualOverridePolicy, ResolvedConfig } from './config.js'
import type { ReviewTarget } from './targets.js'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { UserQuestionService } from '@deepseek-ai/dsh-user-questions'

const APPROVE = '仍然批准一次'
const DENY = '保持拒绝'

type OverrideOutcome = 'missing-exact-action' | 'not-configured' | 'no-service' | 'cancelled' | 'invalid-answer' | 'approved' | 'rejected' | 'not-live-root' | 'no-provider' | 'failed'
export interface ManualOverrideResult { readonly requested: boolean; readonly outcome: OverrideOutcome }
interface GuardianForOverride { readonly status: string; readonly rationale?: string | null; readonly failure?: string | null; readonly riskLevel?: string | null; readonly userAuthorization?: string | null }
interface QuestionAnswer { readonly id: string; readonly selected: readonly string[]; readonly custom?: string }
type UserQuestionsLike = Pick<UserQuestionService, 'ask'>
interface OverrideRequest { readonly agent: Agent; readonly signal?: AbortSignal }
function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : undefined
}
function shouldAsk(status: string, policy: ManualOverridePolicy): boolean {
  if (policy === 'never' || status === 'aborted') return false
  if (status === 'denied') return policy === 'denied-only' || policy === 'denied-and-unavailable'
  return (status === 'timedOut' || status === 'failed') && policy === 'denied-and-unavailable'
}
function detailFor(target: ReviewTarget, guardian: GuardianForOverride): string {
  const action = JSON.stringify(target.arguments, null, 2)
  const rationale = guardian.rationale ?? guardian.failure ?? 'Guardian 无法完成审查。'
  return [`操作：${target.summary}`, `风险：${guardian.riskLevel ?? 'unknown'}`, `用户授权：${guardian.userAuthorization ?? 'unknown'}`,
    `Guardian：${rationale}`, '', '精确工具参数：', action].join('\n')
}
export async function requestManualOverride(input: {
  service?: UserQuestionsLike; request: OverrideRequest; lifecycleSignal: AbortSignal; reviewId: string
  target: ReviewTarget; guardian: GuardianForOverride; config: ResolvedConfig
}): Promise<ManualOverrideResult> {
  const { service, request, lifecycleSignal, reviewId, target, guardian, config } = input
  if (target.kind === 'extension-permission' && target.hasExactCall !== true) return Object.freeze({ requested: false, outcome: 'missing-exact-action' })
  if (!shouldAsk(guardian.status, config.manualOverride)) return Object.freeze({ requested: false, outcome: 'not-configured' })
  if (service === undefined) return Object.freeze({ requested: false, outcome: 'no-service' })
  if (request.signal?.aborted || lifecycleSignal.aborted) return Object.freeze({ requested: false, outcome: 'cancelled' })
  const signals = [request.signal, lifecycleSignal].filter((item): item is AbortSignal => item !== undefined)
  const signal = signals.length === 1 ? signals[0] as AbortSignal : AbortSignal.any(signals)
  const questionId = `auto-review-override:${reviewId}`
  try {
    const answer = await service.ask({ agent: request.agent, signal, questions: [{
      id: questionId, header: 'Guardian 警告', question: 'Guardian 未批准此操作。是否由你人工批准这一次精确调用？',
      detail: detailFor(target, guardian), options: [
        { label: DENY, description: '阻止本次操作，不授予额外权限。' },
        { label: APPROVE, description: '只批准当前记录的工具调用一次。' },
      ], multiSelect: false,
    }] })
    const matching = answer.answers.filter(item => item.id === questionId)
    if (matching.length !== 1) return Object.freeze({ requested: true, outcome: 'invalid-answer' })
    const selected = matching[0] as QuestionAnswer
    const approved = selected.custom === undefined && selected.selected.length === 1 && selected.selected[0] === APPROVE
    return Object.freeze({ requested: true, outcome: approved ? 'approved' : 'rejected' })
  } catch (error: unknown) {
    const code = errorCode(error)
    if (request.signal?.aborted || lifecycleSignal.aborted || code === 'ASK_ABORTED') return Object.freeze({ requested: true, outcome: 'cancelled' })
    if (code === 'DELEGATED_CALLER' || code === 'CALLER_NOT_LIVE') return Object.freeze({ requested: false, outcome: 'not-live-root' })
    if (code === 'NO_PROVIDER') return Object.freeze({ requested: false, outcome: 'no-provider' })
    return Object.freeze({ requested: true, outcome: 'failed' })
  }
}

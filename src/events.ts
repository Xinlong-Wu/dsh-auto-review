import { deepFreeze } from './freeze.js'

export const AUTO_REVIEW_STARTED = 'auto-review/started'
export const AUTO_REVIEW_COMPLETED = 'auto-review/completed'
export const AUTO_REVIEW_START_EVENT = 'auto-review/start'
export const AUTO_REVIEW_STATUS_EVENT = 'auto-review/status'
export const AUTO_REVIEW_END_EVENT = 'auto-review/end'

export interface AutoReviewStartData {
  readonly schemaVersion: 1
  readonly reviewId: string
  readonly callId: string | null
  readonly toolName: string
  readonly targetKind: string
  readonly targetSummary: string
  readonly trajectoryEnabled?: boolean
  readonly startedAt: number
}

export interface AutoReviewStatusData {
  readonly schemaVersion: 1
  readonly reviewId: string
  readonly phase: 'awaiting-manual-approval'
  readonly changedAt: number
}

export interface AutoReviewEndData {
  readonly schemaVersion: 1
  readonly reviewId: string
  readonly completedAt: number
  readonly durationMs: number
  readonly automatedOutcome: string
  readonly finalOutcome: string
  readonly decisionSource: string
  readonly guardianStatus: string
  readonly guardianReason?: string | null
  readonly riskLevel: string | null
  readonly userAuthorization: string | null
  readonly failure: string | null
  readonly manualOverrideStatus: string
  readonly auditPersisted: boolean
  readonly auditDisabled: boolean
  readonly auditFailure: string | null
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'auto-review/start': AutoReviewStartData
    'auto-review/status': AutoReviewStatusData
    'auto-review/end': AutoReviewEndData
  }
}

const MAX_GUARDIAN_REASON_CHARS = 240

export function guardianReasonSummary(value: string | null): string | null {
  if (value === null) return null
  const compact = value
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/([?&][^=\s&]+)=([^&\s]+)/gu, '$1=[redacted]')
    .replace(/\b(authorization|bearer|token|password|passwd|secret|api[_-]?key)\b(\s*[:=]\s*|\s+)([^\s,;]+)/giu, '$1$2[redacted]')
  if (compact === '') return null
  return compact.slice(0, MAX_GUARDIAN_REASON_CHARS)
}

export interface AutoReviewStartedPayload extends AutoReviewStartData {
  readonly sessionId: string
}

export interface AutoReviewCompletedPayload extends AutoReviewStartData, AutoReviewEndData {
  readonly sessionId: string
}

interface ObserverContext {
  events?: {
    dispatch?: (mode: 'emit', args: [string, unknown]) => Array<(payload: unknown) => unknown>
  }
  logger?: { warn?: (message: string) => void }
}

export function emitObserved<T>(ctx: ObserverContext, name: string, payload: T): T {
  const frozen = deepFreeze(payload)
  const callbacks = ctx.events?.dispatch?.('emit', [name, frozen]) ?? []
  for (const callback of callbacks) {
    try {
      const returned = callback(frozen)
      void Promise.resolve(returned).catch((error: unknown) => {
        ctx.logger?.warn?.(`auto-review observer ${name} rejected: ${error instanceof Error ? error.message : String(error)}`)
      })
    } catch (error: unknown) {
      ctx.logger?.warn?.(`auto-review observer ${name} threw: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return frozen
}

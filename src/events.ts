import { deepFreeze } from './freeze.js'

export const AUTO_REVIEW_STARTED = 'auto-review/started'
export const AUTO_REVIEW_COMPLETED = 'auto-review/completed'

export interface AutoReviewStartedPayload {
  readonly schemaVersion: 1
  readonly reviewId: string
  readonly sessionId: string
  readonly callId: string | null
  readonly toolName: string
  readonly targetKind: string
  readonly startedAt: string
}

export interface AutoReviewCompletedPayload extends AutoReviewStartedPayload {
  readonly completedAt: string
  readonly durationMs: number
  readonly approvalOutcome: string
  readonly guardianStatus: string
  readonly manualOverride: string
  readonly auditPersisted: boolean
}

interface ObserverContext {
  events?: {
    dispatch?: (mode: 'emit', args: readonly [string, unknown]) => Array<(payload: unknown) => unknown>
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

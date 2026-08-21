import type { ManualOverridePolicy, ResolvedConfig } from './config.js'
import type { ReviewTarget } from './targets.js'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'

export type OverrideOutcome =
  | 'missing-exact-action'
  | 'not-configured'
  | 'cancelled'
  | 'approved'
  | 'rejected'
  | 'unavailable'
  | 'failed'

export interface ManualOverrideResult {
  readonly requested: boolean
  readonly outcome: OverrideOutcome
}

interface GuardianForOverride {
  readonly status: string
}

function shouldRequest(status: string, policy: ManualOverridePolicy): boolean {
  if (policy === 'never' || status === 'aborted') return false
  if (status === 'denied') return policy === 'denied-only' || policy === 'denied-and-unavailable'
  return (status === 'timedOut' || status === 'failed') && policy === 'denied-and-unavailable'
}

export async function requestManualOverride(input: {
  requestApproval: () => Promise<ApprovalOutcome>
  requestSignal?: AbortSignal
  lifecycleSignal: AbortSignal
  target: ReviewTarget
  guardian: GuardianForOverride
  config: ResolvedConfig
  onAwaitingApproval?: () => void
}): Promise<ManualOverrideResult> {
  const { requestApproval, requestSignal, lifecycleSignal, target, guardian, config, onAwaitingApproval } = input
  if (target.kind === 'extension-permission' && target.hasExactCall !== true) {
    return Object.freeze({ requested: false, outcome: 'missing-exact-action' })
  }
  if (!shouldRequest(guardian.status, config.manualOverride)) {
    return Object.freeze({ requested: false, outcome: 'not-configured' })
  }
  if (requestSignal?.aborted || lifecycleSignal.aborted) {
    return Object.freeze({ requested: false, outcome: 'cancelled' })
  }

  onAwaitingApproval?.()
  try {
    const outcome = await requestApproval()
    if (requestSignal?.aborted || lifecycleSignal.aborted || outcome === 'cancelled') {
      return Object.freeze({ requested: true, outcome: 'cancelled' })
    }
    if (outcome === 'allowed-once') return Object.freeze({ requested: true, outcome: 'approved' })
    if (outcome === 'rejected') return Object.freeze({ requested: true, outcome: 'rejected' })
    return Object.freeze({ requested: true, outcome: 'unavailable' })
  } catch {
    if (requestSignal?.aborted || lifecycleSignal.aborted) {
      return Object.freeze({ requested: true, outcome: 'cancelled' })
    }
    return Object.freeze({ requested: true, outcome: 'failed' })
  }
}

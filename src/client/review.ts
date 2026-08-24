import type {
  ChatConversationViewNode,
  ConversationLocation,
  ConversationNodeContext,
  ConversationNodeDefinition,
  ConversationViewNode,
  RunningToolCall,
  ToolResultNode,
} from '@deepseek-ai/dsh-client-runtime/client'
import type { SessionEvent } from '@deepseek-ai/dsh-session'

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

export interface AutoReviewViewState {
  readonly start: AutoReviewStartData
  readonly startSeq: number
  readonly phase: 'reviewing' | 'awaiting-manual-approval' | 'completed'
  readonly end?: AutoReviewEndData
  readonly endSeq?: number
}

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface ChatNodeDataMap {
    'auto-review': AutoReviewViewState
  }
}

interface AutoReviewChatNode extends ChatConversationViewNode {
  readonly kind: 'tool-call'
  readonly data: { readonly root: RunningToolCall | ToolResultNode }
}

interface AutoReviewTrajectoryNode extends ConversationViewNode {
  readonly target: 'trajectory'
  readonly anchorSeq: number
  readonly location: ConversationLocation
  readonly data: { readonly kind: 'tool'; readonly root: RunningToolCall | ToolResultNode }
}

interface AutoReviewFallbackNode extends ConversationViewNode {
  readonly target: 'chat'
  readonly anchorSeq: number
  readonly location: ConversationLocation
  readonly visibility: 'visible'
  readonly data: AutoReviewViewState
}

export function statusLabel(state: AutoReviewViewState): string {
  if (state.phase === 'reviewing') return 'Reviewing'
  if (state.phase === 'awaiting-manual-approval') return 'Awaiting approval'
  const outcome = state.end?.finalOutcome
  if (outcome === 'allowed-once') return state.end?.decisionSource === 'manual-override' ? 'Allowed once' : 'Approved'
  if (outcome === 'rejected') return 'Denied'
  if (outcome === 'cancelled') return 'Cancelled'
  return 'Unavailable'
}

export function detailRows(state: AutoReviewViewState): Array<readonly [string, string]> {
  const end = state.end
  return [
    ['Tool', state.start.toolName],
    ['Target', state.start.targetKind],
    ['Guardian', end?.guardianStatus ?? 'running'],
    ...(end?.guardianReason === undefined || end.guardianReason === null ? [] : [['Reason', end.guardianReason] as const]),
    ['Risk', end?.riskLevel ?? '—'],
    ['Authorization', end?.userAuthorization ?? '—'],
    ['Manual approval', end?.manualOverrideStatus ?? '—'],
    ['Audit', end === undefined ? 'pending' : end.auditDisabled ? 'disabled' : end.auditPersisted ? 'persisted' : 'failed'],
    ['Duration', end === undefined ? '—' : `${end.durationMs} ms`],
  ]
}

function startState(event: SessionEvent<'auto-review/start'>): AutoReviewViewState {
  return Object.freeze({ start: event.data, startSeq: event.seq, phase: 'reviewing' })
}

function updateState(state: AutoReviewViewState, event: SessionEvent): AutoReviewViewState {
  if (event.type === 'auto-review/status') return Object.freeze({ ...state, phase: event.data.phase })
  if (event.type === 'auto-review/end') return Object.freeze({ ...state, phase: 'completed', end: event.data, endSeq: event.seq })
  return state
}

function matchLifecycle(event: SessionEvent) {
  if (event.type === 'auto-review/start') return { id: event.data.reviewId, role: 'start' as const }
  if (event.type === 'auto-review/status' || event.type === 'auto-review/end') return { id: event.data.reviewId, role: 'update' as const }
  return null
}

function locationOf(context: ConversationNodeContext<AutoReviewViewState>): ConversationLocation {
  return context.start?.location ?? { kind: 'unresolved' }
}

function toolPosition(context: ConversationNodeContext<AutoReviewViewState>): { turn: number; step: number } {
  const location = locationOf(context)
  if (location.kind === 'step') return { turn: location.turn.turn, step: location.step.step }
  if (location.kind === 'turn') return { turn: location.turn.turn, step: 0 }
  return { turn: 0, step: 0 }
}

function toolArguments(state: AutoReviewViewState): Record<string, string | boolean> {
  return {
    summary: state.start.targetSummary,
    toolName: state.start.toolName,
    targetKind: state.start.targetKind,
    phase: state.phase,
    trajectoryEnabled: state.start.trajectoryEnabled === true,
  }
}

function auditLabel(state: AutoReviewViewState): string {
  const end = state.end
  if (end === undefined) return 'pending'
  return end.auditDisabled ? 'disabled' : end.auditPersisted ? 'persisted' : 'failed'
}

function toolRoot(context: ConversationNodeContext<AutoReviewViewState>): RunningToolCall | ToolResultNode | null {
  const state = context.state
  if (state === undefined) return null
  const callId = `auto-review:${state.start.reviewId}`
  const argsRaw = JSON.stringify(toolArguments(state))
  if (state.end === undefined) {
    const position = toolPosition(context)
    return {
      callId,
      name: 'auto_review',
      argsRaw,
      turn: position.turn,
      step: position.step,
      time: state.start.startedAt,
      callView: null,
      subCalls: [],
    }
  }
  const outputLines = [
    statusLabel(state),
    `Tool: ${state.start.toolName}`,
    `Target: ${state.start.targetKind}`,
    `Guardian: ${state.end.guardianStatus}`,
    ...(state.end.guardianReason === undefined || state.end.guardianReason === null ? [] : [`Reason: ${state.end.guardianReason}`]),
    `Risk: ${state.end.riskLevel ?? '—'}`,
    `Authorization: ${state.end.userAuthorization ?? '—'}`,
    `Manual approval: ${state.end.manualOverrideStatus}`,
    `Audit: ${auditLabel(state)}`,
    `Duration: ${state.end.durationMs} ms`,
  ]
  return {
    kind: 'tool-result',
    seq: state.endSeq ?? state.startSeq,
    time: state.end.completedAt,
    callId,
    call: { name: 'auto_review', argsRaw },
    callTime: state.start.startedAt,
    content: [{ type: 'text', text: outputLines.join('\n') }],
    isError: state.end.finalOutcome !== 'allowed-once',
    callView: null,
    resultView: null,
    subCalls: [],
  }
}

let nativeChatEnabled = false

export function setNativeAutoReviewChatEnabled(enabled: boolean): void {
  nativeChatEnabled = enabled
}

function nativeChatViewNode(context: ConversationNodeContext<AutoReviewViewState>): AutoReviewChatNode | null {
  if (!nativeChatEnabled) return null
  const root = toolRoot(context)
  if (root === null) return null
  return {
    key: context.key,
    kind: 'tool-call',
    id: context.id,
    target: 'chat',
    anchorSeq: context.state?.startSeq ?? 0,
    location: locationOf(context),
    visibility: 'visible',
    data: { root },
  }
}

function fallbackChatViewNode(context: ConversationNodeContext<AutoReviewViewState>): AutoReviewFallbackNode | null {
  if (nativeChatEnabled || context.state === undefined) return null
  return {
    key: context.key,
    kind: 'auto-review',
    id: context.id,
    target: 'chat',
    anchorSeq: context.state.startSeq,
    location: locationOf(context),
    visibility: 'visible',
    data: context.state,
  }
}

function trajectoryViewNode(context: ConversationNodeContext<AutoReviewViewState>): AutoReviewTrajectoryNode | null {
  if (context.state?.start.trajectoryEnabled !== true) return null
  const root = toolRoot(context)
  if (root === null) return null
  return {
    key: context.key,
    kind: context.kind,
    id: context.id,
    target: 'trajectory',
    anchorSeq: context.state.startSeq,
    location: locationOf(context),
    data: { kind: 'tool', root },
  }
}

function lifecycleDefinition(kind: string, target: 'chat' | 'trajectory', build: ConversationNodeDefinition<AutoReviewViewState>['buildViewNode']): ConversationNodeDefinition<AutoReviewViewState> {
  return {
    kind,
    target,
    match: matchLifecycle,
    start: (_context, match) => {
      if (match.event.type !== 'auto-review/start') throw new Error('auto-review lifecycle start requires auto-review/start')
      return startState(match.event)
    },
    update: (context, match) => updateState(context.state, match.event),
    buildViewNode: build,
  }
}

export const autoReviewNativeChatDefinition = lifecycleDefinition('auto-review-native-chat', 'chat', nativeChatViewNode)
export const autoReviewFallbackChatDefinition = lifecycleDefinition('auto-review-fallback-chat', 'chat', fallbackChatViewNode)
export const autoReviewTrajectoryDefinition = lifecycleDefinition('auto-review-trajectory', 'trajectory', trajectoryViewNode)

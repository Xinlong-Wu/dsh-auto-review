import React from 'react'
import type {
  ChatConversationViewNode,
  ClientContext,
  ConversationLocation,
  ConversationNodeContext,
  ConversationNodeDefinition,
  ConversationViewNode,
  RunningToolCall,
  ToolResultNode,
} from '@deepseek-ai/dsh-client-runtime/client'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'

export interface AutoReviewStartData {
  readonly schemaVersion: 1
  readonly reviewId: string
  readonly callId: string | null
  readonly toolName: string
  readonly targetKind: string
  readonly targetSummary: string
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
  readonly kind: 'auto-review'
  readonly data: AutoReviewViewState
}

interface AutoReviewTrajectoryNode extends ConversationViewNode {
  readonly target: 'trajectory'
  readonly anchorSeq: number
  readonly location: ConversationLocation
  readonly data: { readonly kind: 'tool'; readonly root: RunningToolCall | ToolResultNode }
}

const STYLE_ID = 'dsh-auto-review-client-style'
const STYLE = `
.auto-review-settings,.auto-review-card{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:12px;overflow:hidden;transition:border-color .16s,background .16s}
.auto-review-disclosure{width:100%;appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-primary);display:flex;align-items:center;gap:12px;padding:14px 16px;text-align:left;cursor:pointer;font:inherit}
.auto-review-disclosure:hover{background:var(--dsw-alias-interactive-bg-hover)}.auto-review-disclosure:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.auto-review-settings-head-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}.auto-review-disclosure-title{font-size:15px;line-height:1.4;font-weight:600;color:var(--dsw-alias-label-primary)}.auto-review-disclosure-summary{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:1.5;min-width:0}.auto-review-card .auto-review-disclosure-summary{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1}
.auto-review-badge{flex:none;border-radius:999px;padding:2px 8px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary);font-size:11px;white-space:nowrap}
.auto-review-chevron{flex:none;color:var(--dsw-alias-label-tertiary);transition:transform .16s ease}.auto-review-chevron[data-open=true]{transform:rotate(180deg)}
.auto-review-body{border-top:1px solid var(--dsw-alias-border-l2);margin:0 16px;padding:14px 0 12px;display:flex;flex-direction:column;gap:16px}
.auto-review-grid{display:grid;grid-template-columns:minmax(120px,auto) 1fr;gap:8px 16px;margin:0}.auto-review-grid dt{color:var(--dsw-alias-label-tertiary)}.auto-review-grid dd{margin:0;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.auto-review-settings-groups{display:flex;flex-direction:column;gap:18px}.auto-review-settings-group{display:flex;flex-direction:column;gap:10px}.auto-review-settings-group-head{display:flex;align-items:center;gap:10px}.auto-review-settings-group-head h4{font:inherit;font-weight:600;color:var(--dsw-alias-label-primary);margin:0 auto 0 0}.auto-review-settings-group-fields{display:flex;flex-direction:column;gap:12px}
.auto-review-settings-field{display:flex;flex-direction:column;gap:6px;width:100%}.auto-review-settings-label{color:var(--dsw-alias-label-primary)}.auto-review-settings-field small,.auto-review-settings-toggle small{color:var(--dsw-alias-label-tertiary);font-size:12px}
.auto-review-settings-field input,.auto-review-settings-field select{width:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);border-radius:8px;padding:8px 10px;font:inherit}.auto-review-settings-field input:focus-visible,.auto-review-settings-field select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.auto-review-settings-toggle{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:34px;cursor:pointer}.auto-review-settings-toggle-copy{display:flex;flex-direction:column;gap:3px;min-width:0}.auto-review-switch{position:relative;display:inline-flex;flex:none}.auto-review-switch input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}.auto-review-switch-track{width:38px;height:22px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l3);border-radius:999px;background:var(--dsw-alias-bg-layer-3);padding:2px;transition:background .16s,border-color .16s}.auto-review-switch-thumb{display:block;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-label-tertiary);transition:transform .16s,background .16s}.auto-review-switch input:checked+.auto-review-switch-track{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}.auto-review-switch input:checked+.auto-review-switch-track .auto-review-switch-thumb{transform:translateX(16px);background:var(--dsw-alias-label-primary-foreground)}.auto-review-switch input:focus-visible+.auto-review-switch-track{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}.auto-review-settings-toggle:has(input:disabled){opacity:.5;cursor:not-allowed}.auto-review-switch input:disabled{cursor:not-allowed}
.auto-review-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l2)}.auto-review-actions button,.auto-review-reset{border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-button-elevated-fill);color:var(--dsw-alias-label-primary);border-radius:8px;padding:6px 10px;font:inherit;cursor:pointer}.auto-review-actions button:disabled,.auto-review-reset:disabled{opacity:.5;cursor:not-allowed}
.auto-review-error{color:var(--dsw-alias-state-error-primary)}
`

function statusLabel(state: AutoReviewViewState): string {
  if (state.phase === 'reviewing') return 'Reviewing'
  if (state.phase === 'awaiting-manual-approval') return 'Awaiting approval'
  const outcome = state.end?.finalOutcome
  if (outcome === 'allowed-once') return state.end?.decisionSource === 'manual-override' ? 'Allowed once' : 'Approved'
  if (outcome === 'rejected') return 'Denied'
  if (outcome === 'cancelled') return 'Cancelled'
  return 'Unavailable'
}

function detailRows(state: AutoReviewViewState): Array<readonly [string, string]> {
  const end = state.end
  return [
    ['Tool', state.start.toolName],
    ['Target', state.start.targetKind],
    ['Status', statusLabel(state)],
    ['Guardian', end?.guardianStatus ?? 'running'],
    ['Risk', end?.riskLevel ?? '—'],
    ['Authorization', end?.userAuthorization ?? '—'],
    ['Manual approval', end?.manualOverrideStatus ?? '—'],
    ['Audit', end === undefined ? 'pending' : end.auditDisabled ? 'disabled' : end.auditPersisted ? 'persisted' : 'failed'],
    ['Duration', end === undefined ? '—' : `${end.durationMs} ms`],
  ]
}

export function AutoReviewCard(props: PropsRuntime<'conversation.chat.node', 'auto-review'>): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  const state = props.node.data
  return React.createElement('section', { className: 'auto-review-card', 'data-auto-review-id': state.start.reviewId },
    React.createElement('button', {
      type: 'button',
      className: 'auto-review-disclosure',
      'aria-expanded': open,
      'aria-label': `${open ? 'Collapse' : 'Expand'} Guardian Review`,
      onClick: () => setOpen(value => !value),
    },
    React.createElement('span', { className: 'auto-review-disclosure-title' }, 'Guardian Review'),
    React.createElement('span', { className: 'auto-review-disclosure-summary' }, state.start.targetSummary),
    React.createElement('span', { className: 'auto-review-badge' }, statusLabel(state)),
    React.createElement('span', { className: 'auto-review-chevron', 'data-open': open, 'aria-hidden': true }, '⌄')),
    open
      ? React.createElement('div', { className: 'auto-review-body' },
          React.createElement('dl', { className: 'auto-review-grid' },
            ...detailRows(state).flatMap(([label, value]) => [
              React.createElement('dt', { key: `${label}-term` }, label),
              React.createElement('dd', { key: `${label}-value` }, value),
            ])))
      : null)
}

function startState(event: SessionEvent<'auto-review/start'>): AutoReviewViewState {
  return Object.freeze({ start: event.data, startSeq: event.seq, phase: 'reviewing' })
}

function updateState(state: AutoReviewViewState, event: SessionEvent): AutoReviewViewState {
  if (event.type === 'auto-review/status') {
    return Object.freeze({ ...state, phase: event.data.phase })
  }
  if (event.type === 'auto-review/end') {
    return Object.freeze({ ...state, phase: 'completed', end: event.data, endSeq: event.seq })
  }
  return state
}

function matchLifecycle(event: SessionEvent) {
  if (event.type === 'auto-review/start') return { id: event.data.reviewId, role: 'start' as const }
  if (event.type === 'auto-review/status' || event.type === 'auto-review/end') return { id: event.data.reviewId, role: 'update' as const }
  return null
}

function locationOf(context: ConversationNodeContext<AutoReviewViewState>) {
  return context.start?.location ?? { kind: 'unresolved' as const }
}

function chatViewNode(context: ConversationNodeContext<AutoReviewViewState>): AutoReviewChatNode | null {
  if (context.state === undefined) return null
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

function toolPosition(context: ConversationNodeContext<AutoReviewViewState>): { turn: number; step: number } {
  const location = locationOf(context)
  if (location.kind === 'step') return { turn: location.turn.turn, step: location.step.step }
  if (location.kind === 'turn') return { turn: location.turn.turn, step: 0 }
  return { turn: 0, step: 0 }
}

function toolRoot(context: ConversationNodeContext<AutoReviewViewState>): RunningToolCall | ToolResultNode | null {
  const state = context.state
  if (state === undefined) return null
  const callId = `auto-review:${state.start.reviewId}`
  const argsRaw = JSON.stringify({ summary: state.start.targetSummary, targetKind: state.start.targetKind })
  if (state.end === undefined) {
    const position = toolPosition(context)
    return {
      callId,
      name: 'Guardian Review',
      argsRaw,
      turn: position.turn,
      step: position.step,
      time: state.start.startedAt,
      callView: null,
      subCalls: [],
    }
  }
  return {
    kind: 'tool-result',
    seq: state.endSeq ?? state.startSeq,
    time: state.end.completedAt,
    callId,
    call: { name: 'Guardian Review', argsRaw },
    callTime: state.start.startedAt,
    content: [{ type: 'text', text: `${statusLabel(state)}: ${state.start.targetSummary}` }],
    isError: state.end.finalOutcome !== 'allowed-once',
    callView: null,
    resultView: null,
    subCalls: [],
  }
}

function trajectoryViewNode(context: ConversationNodeContext<AutoReviewViewState>): AutoReviewTrajectoryNode | null {
  const root = toolRoot(context)
  if (root === null) return null
  return {
    key: context.key,
    kind: context.kind,
    id: context.id,
    target: 'trajectory',
    anchorSeq: context.state?.startSeq ?? 0,
    location: locationOf(context),
    data: { kind: 'tool', root },
  }
}

export const autoReviewChatDefinition: ConversationNodeDefinition<AutoReviewViewState> = {
  kind: 'auto-review-chat',
  target: 'chat',
  match: matchLifecycle,
  start: (_context, match) => {
    if (match.event.type !== 'auto-review/start') throw new Error('auto-review chat start requires auto-review/start')
    return startState(match.event)
  },
  update: (context, match) => updateState(context.state, match.event),
  buildViewNode: chatViewNode,
}

export const autoReviewTrajectoryDefinition: ConversationNodeDefinition<AutoReviewViewState> = {
  kind: 'auto-review-trajectory',
  target: 'trajectory',
  match: matchLifecycle,
  start: (_context, match) => {
    if (match.event.type !== 'auto-review/start') throw new Error('auto-review trajectory start requires auto-review/start')
    return startState(match.event)
  },
  update: (context, match) => updateState(context.state, match.event),
  buildViewNode: trajectoryViewNode,
}

export function installAutoReviewPresentation(ctx: ClientContext): void {
  ctx.effect(() => ctx.conversationEvents.register(autoReviewChatDefinition), 'auto-review: Chat lifecycle definition')
  ctx.effect(() => ctx.conversationEvents.register(autoReviewTrajectoryDefinition), 'auto-review: Trajectory lifecycle definition')
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'auto-review',
  }, AutoReviewCard))
  ctx.effect(() => {
    if (typeof document === 'undefined') return () => {}
    if (document.getElementById(STYLE_ID) !== null) return () => {}
    const style = document.createElement('style')
    style.id = STYLE_ID
    style.dataset.plugin = 'dsh-auto-review'
    style.textContent = STYLE
    document.head.appendChild(style)
    return () => style.remove()
  }, 'auto-review: Client styles')
}

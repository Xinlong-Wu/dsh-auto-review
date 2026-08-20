import { Buffer } from 'node:buffer'
import type { ResolvedConfig } from './config.js'
import type { ReviewTarget, SandboxPolicyLike } from './targets.js'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'

export interface SessionEvent { readonly type: string; readonly seq: number; readonly data: object }
export type EvidenceSession = Session
export interface EvidenceRequest { readonly callId?: string; readonly toolName: string; readonly reason?: string }
export interface PlannedAction {
  readonly seq: number; readonly source: 'tool/call' | 'tool/code-dispatch-start'; readonly tool: string
  readonly call_id: string; readonly root_call_id: string; readonly parent_call_id?: string; readonly arguments: unknown
}
export interface ReviewEvidence {
  readonly trusted_environment: Record<string, unknown>; readonly review_target: Record<string, unknown>
  readonly planned_action: Record<string, unknown>; readonly trusted_user_authorization: Array<Record<string, unknown>>
  readonly untrusted_transcript: Array<Record<string, unknown>>
  readonly omitted: { trusted_user_messages: number; transcript_entries: number }
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function stringValue(record: object, key: string): string | undefined { const value = (record as Record<string, unknown>)[key]; return typeof value === 'string' ? value : undefined }
export function utf8Bytes(value: string): number { return Buffer.byteLength(value, 'utf8') }
export function truncateUtf8(value: string, maxBytes: number): { text: string; truncated: boolean } {
  if (utf8Bytes(value) <= maxBytes) return { text: value, truncated: false }
  const suffix = '\n[truncated]'; const suffixBytes = utf8Bytes(suffix)
  if (maxBytes <= suffixBytes) return { text: Buffer.from(value).subarray(0, maxBytes).toString('utf8').replace(/\uFFFD$/u, ''), truncated: true }
  const source = Buffer.from(value); let end = maxBytes - suffixBytes
  while (end > 0 && ((source[end] ?? 0) & 0b1100_0000) === 0b1000_0000) end -= 1
  return { text: source.subarray(0, end).toString('utf8') + suffix, truncated: true }
}
function contentSummary(content: unknown, maxBytes: number): { text: string; truncated: boolean } {
  const parts: string[] = []
  if (Array.isArray(content)) for (const raw of content) {
    if (!isRecord(raw)) continue
    if (raw.type === 'text' && typeof raw.text === 'string') parts.push(raw.text)
    else if (raw.type === 'tool-call') parts.push(`[tool-call ${String(raw.name)} ${String(raw.arguments)}]`)
    else if (raw.type === 'image') parts.push('[image omitted]')
  }
  return truncateUtf8(parts.join('\n'), maxBytes)
}
export function sandboxEscalationTarget(request: { reason?: unknown }): { mode: 'workspace-write' | 'danger-full-access'; justification: string } | undefined {
  if (typeof request.reason !== 'string') return undefined
  const match = /^escalate sandbox to (workspace-write|danger-full-access):\s+(\S[\s\S]*)$/u.exec(request.reason)
  return match === null ? undefined : { mode: match[1] as 'workspace-write' | 'danger-full-access', justification: match[2] as string }
}
export function findPlannedAction(session: EvidenceSession, request: EvidenceRequest, { required = true }: { required?: boolean } = {}): PlannedAction | undefined {
  if (typeof request.callId !== 'string' || request.callId.length === 0) { if (!required) return undefined; throw new Error('auto-review: approval request has no callId') }
  const matches: PlannedAction[] = []
  for (const event of session.events) {
    const data = event.data as Record<string, unknown>
    if (event.type === 'tool/call' && data.callId === request.callId) {
      const rawArguments = stringValue(data, 'arguments'); if (rawArguments === undefined) throw new Error('auto-review: logged tool arguments are not valid JSON')
      let argumentsValue: unknown
      try { argumentsValue = JSON.parse(rawArguments) as unknown } catch { throw new Error('auto-review: logged tool arguments are not valid JSON') }
      const name = stringValue(data, 'name'); const callId = stringValue(data, 'callId'); if (name === undefined || callId === undefined) continue
      matches.push({ seq: event.seq, source: 'tool/call', tool: name, call_id: callId, root_call_id: callId, arguments: argumentsValue })
    } else if (event.type === 'tool/code-dispatch-start' && data.subCallId === request.callId) {
      const name = stringValue(data, 'name'); const subCallId = stringValue(data, 'subCallId')
      const rootCallId = stringValue(data, 'rootCallId'); const parentCallId = stringValue(data, 'parentCallId')
      if (name === undefined || subCallId === undefined || rootCallId === undefined || parentCallId === undefined) continue
      matches.push({ seq: event.seq, source: 'tool/code-dispatch-start', tool: name, call_id: subCallId, root_call_id: rootCallId, parent_call_id: parentCallId, arguments: data.arguments })
    }
  }
  if (matches.length !== 1) { if (!required && matches.length === 0) return undefined; throw new Error(`auto-review: expected one logged action for ${request.callId}, found ${matches.length}`) }
  const action = matches[0] as PlannedAction
  if (action.tool !== request.toolName) throw new Error(`auto-review: approval tool ${request.toolName} does not match logged tool ${action.tool}`)
  return action
}
function trustedUserEntries(events: readonly SessionEvent[], maxEntryBytes: number): Array<Record<string, unknown>> {
  const entries: Array<Record<string, unknown>> = []
  for (const event of events) {
    if (event.type !== 'user/message') continue
    const data = event.data as Record<string, unknown>
    const source = isRecord(data.source) ? data.source : undefined
    if (source?.kind !== 'user') continue
    const summary = contentSummary(data.content, maxEntryBytes)
    entries.push({ seq: event.seq, text: summary.text, ...(summary.truncated ? { truncated: true } : {}) })
  }
  return entries
}
function untrustedEntry(event: SessionEvent, maxEntryBytes: number): Record<string, unknown> | undefined {
  const data = event.data as Record<string, unknown>
  if (event.type === 'assistant/message') {
    const message = isRecord(data.message) ? data.message : {}; const summary = contentSummary(message.content, maxEntryBytes)
    return { seq: event.seq, kind: 'assistant', content: summary.text, ...(summary.truncated ? { truncated: true } : {}) }
  }
  if (event.type === 'tool/call') {
    const summary = truncateUtf8(stringValue(data, 'arguments') ?? '', maxEntryBytes)
    return { seq: event.seq, kind: 'tool-call', tool: data.name, call_id: data.callId, arguments: summary.text, ...(summary.truncated ? { truncated: true } : {}) }
  }
  if (event.type === 'tool/code-dispatch-start') {
    const summary = truncateUtf8(JSON.stringify(data.arguments), maxEntryBytes)
    return { seq: event.seq, kind: 'tool-code-dispatch', tool: data.name, call_id: data.subCallId, arguments: summary.text, ...(summary.truncated ? { truncated: true } : {}) }
  }
  if (event.type === 'tool/result') {
    const message = isRecord(data.message) ? data.message : {}; const source = isRecord(message.source) ? message.source : {}
    const content = Array.isArray(message.content) ? message.content : []; const first = isRecord(content[0]) ? content[0] : {}
    const error = isRecord(data.error) ? data.error : undefined
    return { seq: event.seq, kind: 'tool-result-status', call_id: source.callId, is_error: first.isError === true,
      ...(error === undefined ? {} : { error: { name: error.name, code: error.code } }), content: '[tool output omitted]' }
  }
  if (event.type === 'user/message') {
    const source = isRecord(data.source) ? data.source : undefined; if (source?.kind === 'user') return undefined
    const summary = contentSummary(data.content, maxEntryBytes)
    return { seq: event.seq, kind: 'plugin-or-context', source: source?.kind ?? 'unknown', content: summary.text, ...(summary.truncated ? { truncated: true } : {}) }
  }
  return undefined
}
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isRecord(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  return JSON.stringify(value) as string
}
function serializedBytes(value: unknown): number { return utf8Bytes(JSON.stringify(value)) }
export function buildEvidence(input: {
  session: EvidenceSession; request: EvidenceRequest; target: ReviewTarget
  sandboxPolicy: { resolve(input: { session: EvidenceSession }): SandboxPolicyLike }; config: ResolvedConfig
}): ReviewEvidence {
  const { session, request, target, sandboxPolicy, config } = input
  const plannedAction = findPlannedAction(session, request, { required: target.kind !== 'extension-permission' || target.hasExactCall === true })
  const actionArguments = plannedAction?.arguments ?? target.arguments
  if (plannedAction !== undefined && target.arguments !== undefined && canonicalJson(plannedAction.arguments) !== canonicalJson(target.arguments)) throw new Error('auto-review: pending target arguments do not match the logged exact action')
  const actionText = JSON.stringify(actionArguments); if (utf8Bytes(actionText) > config.maxActionBytes) throw new Error(`auto-review: planned action exceeds maxActionBytes ${config.maxActionBytes}`)
  const policy = sandboxPolicy.resolve({ session }); const { arguments: _arguments, ...targetWithoutArguments } = target
  const evidence: ReviewEvidence = {
    trusted_environment: { cwd: session.header?.cwd ?? null, sandbox_mode: policy.mode, workspace_root: policy.workspaceRoot }, review_target: targetWithoutArguments,
    planned_action: plannedAction === undefined
      ? { seq: null, source: 'approval-request', tool: request.toolName, call_id: request.callId ?? null, arguments: actionArguments, approval_reason: request.reason ?? null }
      : { ...plannedAction, approval_reason: request.reason ?? null },
    trusted_user_authorization: [], untrusted_transcript: [], omitted: { trusted_user_messages: 0, transcript_entries: 0 },
  }
  if (serializedBytes(evidence) > config.maxEvidenceBytes) throw new Error(`auto-review: required action evidence exceeds maxEvidenceBytes ${config.maxEvidenceBytes}`)
  const trusted = trustedUserEntries(session.events, config.maxEntryBytes)
  for (const entry of trusted.slice(-config.maxTranscriptEntries).reverse()) {
    if (entry.truncated === true) { evidence.omitted.trusted_user_messages += 1; continue }
    const candidate = { ...evidence, trusted_user_authorization: [entry, ...evidence.trusted_user_authorization] }
    if (serializedBytes(candidate) > config.maxEvidenceBytes) evidence.omitted.trusted_user_messages += 1; else evidence.trusted_user_authorization.unshift(entry)
  }
  evidence.omitted.trusted_user_messages += Math.max(0, trusted.length - config.maxTranscriptEntries)
  const transcript = session.events.map(event => untrustedEntry(event, config.maxEntryBytes)).filter((entry): entry is Record<string, unknown> => entry !== undefined)
  const considered = transcript.slice(-config.maxTranscriptEntries)
  for (const entry of considered.reverse()) {
    const candidate = { ...evidence, untrusted_transcript: [entry, ...evidence.untrusted_transcript] }
    if (serializedBytes(candidate) > config.maxEvidenceBytes) evidence.omitted.transcript_entries += 1; else evidence.untrusted_transcript.unshift(entry)
  }
  evidence.omitted.transcript_entries += Math.max(0, transcript.length - config.maxTranscriptEntries)
  return Object.freeze(evidence)
}

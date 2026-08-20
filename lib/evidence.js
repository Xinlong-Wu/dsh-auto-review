import { Buffer } from 'node:buffer'

export function utf8Bytes(value) {
  return Buffer.byteLength(value, 'utf8')
}

export function truncateUtf8(value, maxBytes) {
  if (utf8Bytes(value) <= maxBytes) return { text: value, truncated: false }
  const suffix = '\n[truncated]'
  const suffixBytes = utf8Bytes(suffix)
  if (maxBytes <= suffixBytes) return { text: Buffer.from(value).subarray(0, maxBytes).toString('utf8').replace(/\uFFFD$/u, ''), truncated: true }
  const source = Buffer.from(value)
  let end = maxBytes - suffixBytes
  while (end > 0 && (source[end] & 0b1100_0000) === 0b1000_0000) end -= 1
  return { text: source.subarray(0, end).toString('utf8') + suffix, truncated: true }
}

function contentSummary(content, maxBytes) {
  const parts = []
  for (const block of content ?? []) {
    if (block?.type === 'text') parts.push(block.text)
    else if (block?.type === 'tool-call') parts.push(`[tool-call ${block.name} ${block.arguments}]`)
    else if (block?.type === 'image') parts.push('[image omitted]')
  }
  return truncateUtf8(parts.join('\n'), maxBytes)
}

export function sandboxEscalationTarget(request) {
  if (typeof request.reason !== 'string') return undefined
  const match = /^escalate sandbox to (workspace-write|danger-full-access):\s+\S/u.exec(request.reason)
  return match?.[1]
}

export function findPlannedAction(session, request) {
  if (typeof request.callId !== 'string' || request.callId.length === 0) {
    throw new Error('auto-review: approval request has no callId')
  }
  const matches = session.events.filter(event => event.type === 'tool/call' && event.data.callId === request.callId)
  if (matches.length !== 1) throw new Error(`auto-review: expected one tool/call for ${request.callId}, found ${matches.length}`)
  const event = matches[0]
  if (event.data.name !== request.toolName) {
    throw new Error(`auto-review: approval tool ${request.toolName} does not match logged tool ${event.data.name}`)
  }
  return {
    seq: event.seq,
    tool: event.data.name,
    call_id: event.data.callId,
    arguments: event.data.arguments,
    approval_reason: request.reason ?? null,
  }
}

function trustedUserEntries(events, maxEntryBytes) {
  const entries = []
  for (const event of events) {
    if (event.type !== 'user/message' || event.data.source?.kind !== 'user') continue
    const summary = contentSummary(event.data.content, maxEntryBytes)
    entries.push({ seq: event.seq, text: summary.text, ...(summary.truncated ? { truncated: true } : {}) })
  }
  return entries
}

function untrustedEntry(event, maxEntryBytes) {
  if (event.type === 'assistant/message') {
    const summary = contentSummary(event.data.message.content, maxEntryBytes)
    return { seq: event.seq, kind: 'assistant', content: summary.text, ...(summary.truncated ? { truncated: true } : {}) }
  }
  if (event.type === 'tool/call') {
    const summary = truncateUtf8(event.data.arguments, maxEntryBytes)
    return {
      seq: event.seq,
      kind: 'tool-call',
      tool: event.data.name,
      call_id: event.data.callId,
      arguments: summary.text,
      ...(summary.truncated ? { truncated: true } : {}),
    }
  }
  if (event.type === 'tool/result') {
    return {
      seq: event.seq,
      kind: 'tool-result-status',
      call_id: event.data.message.source.callId,
      is_error: event.data.message.content[0]?.isError === true,
      ...(event.data.error === undefined ? {} : { error: { name: event.data.error.name, code: event.data.error.code } }),
      content: '[tool output omitted]',
    }
  }
  if (event.type === 'user/message' && event.data.source?.kind !== 'user') {
    const summary = contentSummary(event.data.content, maxEntryBytes)
    return {
      seq: event.seq,
      kind: 'plugin-or-context',
      source: event.data.source?.kind ?? 'unknown',
      content: summary.text,
      ...(summary.truncated ? { truncated: true } : {}),
    }
  }
  return undefined
}

function serializedBytes(value) {
  return utf8Bytes(JSON.stringify(value))
}

export function buildEvidence({ session, request, sandboxPolicy, config }) {
  const sandboxTarget = sandboxEscalationTarget(request)
  if (sandboxTarget === undefined) throw new Error('auto-review: request is not a recognized sandbox escalation')
  const plannedAction = findPlannedAction(session, request)
  if (utf8Bytes(plannedAction.arguments) > config.maxActionBytes) {
    throw new Error(`auto-review: planned action exceeds maxActionBytes ${config.maxActionBytes}`)
  }
  let parsedArguments
  try {
    parsedArguments = JSON.parse(plannedAction.arguments)
  } catch {
    throw new Error('auto-review: planned action arguments are not valid JSON')
  }
  if (typeof parsedArguments !== 'object' || parsedArguments === null || Array.isArray(parsedArguments)
    || parsedArguments.sandbox_permissions !== sandboxTarget
    || typeof parsedArguments.justification !== 'string' || parsedArguments.justification.trim() === '') {
    throw new Error('auto-review: logged tool arguments do not prove the requested sandbox escalation')
  }
  plannedAction.sandbox_target = sandboxTarget
  const policy = sandboxPolicy.resolve({ session })
  const evidence = {
    trusted_environment: {
      cwd: session.header?.cwd ?? null,
      sandbox_mode: policy.mode,
      workspace_root: policy.workspaceRoot,
    },
    planned_action: plannedAction,
    trusted_user_authorization: [],
    untrusted_transcript: [],
    omitted: { trusted_user_messages: 0, transcript_entries: 0 },
  }
  if (serializedBytes(evidence) > config.maxEvidenceBytes) {
    throw new Error(`auto-review: required action evidence exceeds maxEvidenceBytes ${config.maxEvidenceBytes}`)
  }

  const trusted = trustedUserEntries(session.events, config.maxEntryBytes)
  for (const entry of trusted.slice(-config.maxTranscriptEntries).reverse()) {
    if (entry.truncated === true) {
      evidence.omitted.trusted_user_messages += 1
      continue
    }
    const candidate = { ...evidence, trusted_user_authorization: [entry, ...evidence.trusted_user_authorization] }
    if (serializedBytes(candidate) > config.maxEvidenceBytes) {
      evidence.omitted.trusted_user_messages += 1
    } else {
      evidence.trusted_user_authorization.unshift(entry)
    }
  }
  evidence.omitted.trusted_user_messages += Math.max(0, trusted.length - config.maxTranscriptEntries)

  const transcript = session.events
    .map(event => untrustedEntry(event, config.maxEntryBytes))
    .filter(Boolean)
  let accepted = 0
  for (const entry of transcript.slice(-config.maxTranscriptEntries).reverse()) {
    const candidate = { ...evidence, untrusted_transcript: [entry, ...evidence.untrusted_transcript] }
    if (serializedBytes(candidate) > config.maxEvidenceBytes) {
      evidence.omitted.transcript_entries += 1
    } else {
      evidence.untrusted_transcript.unshift(entry)
      accepted += 1
    }
  }
  evidence.omitted.transcript_entries += Math.max(0, transcript.length - Math.min(config.maxTranscriptEntries, transcript.length))
  evidence.omitted.transcript_entries += Math.max(0, Math.min(config.maxTranscriptEntries, transcript.length) - accepted - evidence.omitted.transcript_entries)
  return Object.freeze(evidence)
}

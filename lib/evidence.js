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
  const match = /^escalate sandbox to (workspace-write|danger-full-access):\s+(\S[\s\S]*)$/u.exec(request.reason)
  return match === null ? undefined : { mode: match[1], justification: match[2] }
}

export function findPlannedAction(session, request, { required = true } = {}) {
  if (typeof request.callId !== 'string' || request.callId.length === 0) {
    if (!required) return undefined
    throw new Error('auto-review: approval request has no callId')
  }
  const matches = []
  for (const event of session.events) {
    if (event.type === 'tool/call' && event.data.callId === request.callId) {
      let argumentsValue
      try {
        argumentsValue = JSON.parse(event.data.arguments)
      } catch {
        throw new Error('auto-review: logged tool arguments are not valid JSON')
      }
      matches.push({
        seq: event.seq,
        source: 'tool/call',
        tool: event.data.name,
        call_id: event.data.callId,
        root_call_id: event.data.callId,
        arguments: argumentsValue,
      })
    } else if (event.type === 'tool/code-dispatch-start' && event.data.subCallId === request.callId) {
      matches.push({
        seq: event.seq,
        source: 'tool/code-dispatch-start',
        tool: event.data.name,
        call_id: event.data.subCallId,
        root_call_id: event.data.rootCallId,
        parent_call_id: event.data.parentCallId,
        arguments: event.data.arguments,
      })
    }
  }
  if (matches.length !== 1) {
    if (!required && matches.length === 0) return undefined
    throw new Error(`auto-review: expected one logged action for ${request.callId}, found ${matches.length}`)
  }
  const action = matches[0]
  if (action.tool !== request.toolName) {
    throw new Error(`auto-review: approval tool ${request.toolName} does not match logged tool ${action.tool}`)
  }
  return action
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
  if (event.type === 'tool/code-dispatch-start') {
    const summary = truncateUtf8(JSON.stringify(event.data.arguments), maxEntryBytes)
    return {
      seq: event.seq,
      kind: 'tool-code-dispatch',
      tool: event.data.name,
      call_id: event.data.subCallId,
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

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function serializedBytes(value) {
  return utf8Bytes(JSON.stringify(value))
}

export function buildEvidence({ session, request, target, sandboxPolicy, config }) {
  const plannedAction = findPlannedAction(session, request, { required: target.kind !== 'extension-permission' || target.hasExactCall })
  const actionArguments = plannedAction?.arguments ?? target.arguments
  if (plannedAction !== undefined && target.arguments !== undefined
    && canonicalJson(plannedAction.arguments) !== canonicalJson(target.arguments)) {
    throw new Error('auto-review: pending target arguments do not match the logged exact action')
  }
  const actionText = JSON.stringify(actionArguments)
  if (utf8Bytes(actionText) > config.maxActionBytes) {
    throw new Error(`auto-review: planned action exceeds maxActionBytes ${config.maxActionBytes}`)
  }
  const policy = sandboxPolicy.resolve({ session })
  const { arguments: _arguments, ...targetWithoutArguments } = target
  const evidence = {
    trusted_environment: {
      cwd: session.header?.cwd ?? null,
      sandbox_mode: policy.mode,
      workspace_root: policy.workspaceRoot,
    },
    review_target: targetWithoutArguments,
    planned_action: plannedAction === undefined
      ? {
          seq: null,
          source: 'approval-request',
          tool: request.toolName,
          call_id: request.callId ?? null,
          arguments: actionArguments,
          approval_reason: request.reason ?? null,
        }
      : {
          ...plannedAction,
          approval_reason: request.reason ?? null,
        },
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
    if (serializedBytes(candidate) > config.maxEvidenceBytes) evidence.omitted.trusted_user_messages += 1
    else evidence.trusted_user_authorization.unshift(entry)
  }
  evidence.omitted.trusted_user_messages += Math.max(0, trusted.length - config.maxTranscriptEntries)

  const transcript = session.events.map(event => untrustedEntry(event, config.maxEntryBytes)).filter(Boolean)
  const considered = transcript.slice(-config.maxTranscriptEntries)
  for (const entry of considered.reverse()) {
    const candidate = { ...evidence, untrusted_transcript: [entry, ...evidence.untrusted_transcript] }
    if (serializedBytes(candidate) > config.maxEvidenceBytes) evidence.omitted.transcript_entries += 1
    else evidence.untrusted_transcript.unshift(entry)
  }
  evidence.omitted.transcript_entries += Math.max(0, transcript.length - config.maxTranscriptEntries)
  return Object.freeze(evidence)
}

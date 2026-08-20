import { randomUUID } from 'node:crypto'
import { parseAndEnforceDecision } from './decision.js'
import { REVIEW_SYSTEM_PROMPT, reviewUserPrompt } from './prompt.js'
import { resolveReviewRoute } from './config.js'
import { deepFreeze } from './freeze.js'

function createReviewMessage(evidence) {
  return deepFreeze({
    id: `auto-review-${randomUUID()}`,
    role: 'user',
    content: [{ type: 'text', text: reviewUserPrompt(evidence) }],
    source: { kind: 'plugin', plugin: 'dsh-auto-review' },
  })
}

function finishFailure(reason) {
  if (reason === undefined || reason.kind === 'stop') return undefined
  if (reason.kind === 'tool-calls') return 'reviewer-produced-tool-calls'
  if (reason.kind === 'max-tokens') return 'reviewer-output-truncated'
  if (reason.kind === 'aborted') return 'reviewer-aborted'
  if (reason.kind === 'error') return 'reviewer-error'
  return 'reviewer-unknown-finish'
}

async function collectReviewText(stream, signal) {
  const partials = new Map()
  const order = []
  let finish
  let producedToolCall = false
  const ensure = (index, type) => {
    let partial = partials.get(index)
    if (partial === undefined) {
      partial = { type, text: '' }
      partials.set(index, partial)
      order.push(index)
    }
    return partial
  }
  for await (const chunk of stream) {
    signal.throwIfAborted()
    if (chunk.type === 'text-delta') {
      const partial = ensure(chunk.index, 'text')
      if (partial.closed !== true) partial.text += chunk.text
    } else if (chunk.type === 'reasoning-delta') {
      ensure(chunk.index, 'reasoning')
    } else if (chunk.type === 'block-start') {
      ensure(chunk.index, chunk.blockType)
      if (chunk.blockType === 'tool-call') producedToolCall = true
    } else if (chunk.type === 'tool-call-delta') {
      ensure(chunk.index, 'tool-call')
      producedToolCall = true
    } else if (chunk.type === 'block-end') {
      const partial = ensure(chunk.index, chunk.block.type)
      if (chunk.block.type === 'tool-call') producedToolCall = true
      partial.type = chunk.block.type
      partial.text = chunk.block.type === 'text' ? chunk.block.text : ''
      partial.closed = true
    } else if (chunk.type === 'finish') {
      finish = chunk.reason
    }
  }
  signal.throwIfAborted()
  if (producedToolCall) throw new Error('auto-review: reviewer produced a tool call')
  const failure = finishFailure(finish)
  if (failure !== undefined) throw new Error(`auto-review: ${failure}`)
  const text = order
    .map(index => partials.get(index))
    .filter(block => block?.type === 'text')
    .map(block => block.text)
    .join('')
    .trim()
  if (text === '') throw new Error('auto-review: reviewer produced no text')
  return text
}

export async function reviewEvidence({ llm, session, requestSignal, lifecycleSignal, evidence, config }) {
  if (requestSignal?.aborted) return { approvalOutcome: 'cancelled', failure: 'request-cancelled' }
  if (lifecycleSignal?.aborted) return { approvalOutcome: 'cancelled', failure: 'plugin-disposed' }
  const timeoutSignal = AbortSignal.timeout(config.timeoutMs)
  const signals = [timeoutSignal, requestSignal, lifecycleSignal].filter(Boolean)
  const signal = signals.length === 1 ? signals[0] : AbortSignal.any(signals)
  const startedAt = Date.now()
  try {
    const route = resolveReviewRoute(config, session)
    const text = await collectReviewText(llm.stream({
      provider: route.provider,
      model: route.model,
      messages: [createReviewMessage(evidence)],
      system: REVIEW_SYSTEM_PROMPT,
      temperature: 0,
      maxTokens: config.maxOutputTokens,
      signal,
      sessionId: session.id,
    }), signal)
    signal.throwIfAborted()
    const decision = parseAndEnforceDecision(text)
    signal.throwIfAborted()
    return {
      approvalOutcome: decision.allowed ? 'allowed-once' : 'rejected',
      decision,
      durationMs: Date.now() - startedAt,
    }
  } catch (error) {
    if (requestSignal?.aborted) {
      return { approvalOutcome: 'cancelled', failure: 'request-cancelled', durationMs: Date.now() - startedAt }
    }
    if (lifecycleSignal?.aborted) {
      return { approvalOutcome: 'cancelled', failure: 'plugin-disposed', durationMs: Date.now() - startedAt }
    }
    const failure = timeoutSignal.aborted ? 'review-timeout' : 'review-failed'
    return {
      approvalOutcome: 'unavailable',
      failure,
      error: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - startedAt,
    }
  }
}

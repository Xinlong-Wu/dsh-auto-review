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

async function nextWithAbort(iterator, signal) {
  signal.throwIfAborted()
  let rejectAbort
  const aborted = new Promise((resolve, reject) => { rejectAbort = reject })
  const onAbort = () => rejectAbort(signal.reason ?? new Error('auto-review: reviewer aborted'))
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([iterator.next(), aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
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
  const iterator = stream[Symbol.asyncIterator]()
  try {
    while (true) {
      const step = await nextWithAbort(iterator, signal)
      if (step.done) break
      const chunk = step.value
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
  } finally {
    if (signal.aborted && typeof iterator.return === 'function') {
      try {
        const cleanup = iterator.return()
        void Promise.resolve(cleanup).catch(() => undefined)
      } catch {
        // Iterator cleanup is best effort after the review has already been aborted.
      }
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
  if (requestSignal?.aborted || lifecycleSignal?.aborted) {
    return { status: 'aborted', failure: requestSignal?.aborted ? 'request-cancelled' : 'plugin-disposed' }
  }
  const timeoutSignal = AbortSignal.timeout(config.timeoutMs)
  const signals = [timeoutSignal, requestSignal, lifecycleSignal].filter(Boolean)
  const signal = signals.length === 1 ? signals[0] : AbortSignal.any(signals)
  const startedAt = Date.now()
  let route
  try {
    route = resolveReviewRoute(config, session)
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
      status: decision.allowed ? 'approved' : 'denied',
      decision,
      route,
      durationMs: Date.now() - startedAt,
    }
  } catch (error) {
    if (requestSignal?.aborted || lifecycleSignal?.aborted) {
      return {
        status: 'aborted',
        failure: requestSignal?.aborted ? 'request-cancelled' : 'plugin-disposed',
        route,
        durationMs: Date.now() - startedAt,
      }
    }
    const timedOut = timeoutSignal.aborted
    return {
      status: timedOut ? 'timedOut' : 'failed',
      failure: timedOut ? 'review-timeout' : 'review-failed',
      error: error instanceof Error ? error.message : String(error),
      route,
      durationMs: Date.now() - startedAt,
    }
  }
}

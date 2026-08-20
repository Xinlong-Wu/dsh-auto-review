import { randomUUID } from 'node:crypto'
import { MessageId, type GenerateOptions, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { parseAndEnforceDecision } from './decision.js'
import type { EnforcedDecision } from './decision.js'
import { REVIEW_SYSTEM_PROMPT, reviewUserPrompt } from './prompt.js'
import { resolveReviewRoute } from './config.js'
import type { ResolvedConfig, RouteSession } from './config.js'
import { deepFreeze } from './freeze.js'

interface FinishReason { readonly kind: string }
interface StreamChunk {
  readonly type: string
  readonly index?: number
  readonly text?: string
  readonly blockType?: string
  readonly block?: { readonly type: string; readonly text?: string }
  readonly reason?: FinishReason
}
export interface LlmLike { stream(input: GenerateOptions): AsyncIterable<StreamChunk> }
type ReviewSession = RouteSession & Pick<Session, 'id'>
interface PartialBlock { type: string; text: string; closed?: boolean }
export type GuardianStatus = 'approved' | 'denied' | 'timedOut' | 'aborted' | 'failed'
export type GuardianResult = Readonly<{
  status: GuardianStatus
  decision?: EnforcedDecision
  route?: { provider: string; model: string }
  durationMs?: number
  failure?: string
  error?: string
}>

function createReviewMessage(evidence: unknown): UserMessage {
  return deepFreeze({
    id: MessageId(`auto-review-${randomUUID()}`), role: 'user', content: [{ type: 'text', text: reviewUserPrompt(evidence) }],
    source: { kind: 'plugin', plugin: 'dsh-auto-review' },
  })
}
function finishFailure(reason: FinishReason | undefined): string | undefined {
  if (reason === undefined || reason.kind === 'stop') return undefined
  if (reason.kind === 'tool-calls') return 'reviewer-produced-tool-calls'
  if (reason.kind === 'max-tokens') return 'reviewer-output-truncated'
  if (reason.kind === 'aborted') return 'reviewer-aborted'
  if (reason.kind === 'error') return 'reviewer-error'
  return 'reviewer-unknown-finish'
}
async function nextWithAbort<T>(iterator: AsyncIterator<T>, signal: AbortSignal): Promise<IteratorResult<T>> {
  signal.throwIfAborted()
  let rejectAbort: (reason?: unknown) => void = () => undefined
  const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject })
  const onAbort = () => rejectAbort(signal.reason ?? new Error('auto-review: reviewer aborted'))
  signal.addEventListener('abort', onAbort, { once: true })
  try { return await Promise.race([iterator.next(), aborted]) } finally { signal.removeEventListener('abort', onAbort) }
}
async function collectReviewText(stream: AsyncIterable<StreamChunk>, signal: AbortSignal): Promise<string> {
  const partials = new Map<number, PartialBlock>(); const order: number[] = []
  let finish: FinishReason | undefined; let producedToolCall = false
  const ensure = (index: number, type: string): PartialBlock => {
    let partial = partials.get(index)
    if (partial === undefined) { partial = { type, text: '' }; partials.set(index, partial); order.push(index) }
    return partial
  }
  const iterator = stream[Symbol.asyncIterator]()
  try {
    while (true) {
      const step = await nextWithAbort(iterator, signal); if (step.done) break
      const chunk = step.value; signal.throwIfAborted(); const index = chunk.index ?? 0
      if (chunk.type === 'text-delta') { const partial = ensure(index, 'text'); if (partial.closed !== true) partial.text += chunk.text ?? '' }
      else if (chunk.type === 'reasoning-delta') ensure(index, 'reasoning')
      else if (chunk.type === 'block-start') { ensure(index, chunk.blockType ?? 'unknown'); if (chunk.blockType === 'tool-call') producedToolCall = true }
      else if (chunk.type === 'tool-call-delta') { ensure(index, 'tool-call'); producedToolCall = true }
      else if (chunk.type === 'block-end') {
        const block = chunk.block ?? { type: 'unknown' }; const partial = ensure(index, block.type)
        if (block.type === 'tool-call') producedToolCall = true
        partial.type = block.type; partial.text = block.type === 'text' ? block.text ?? '' : ''; partial.closed = true
      } else if (chunk.type === 'finish') finish = chunk.reason
    }
  } finally {
    if (signal.aborted && typeof iterator.return === 'function') {
      try { void Promise.resolve(iterator.return()).catch(() => undefined) } catch { /* best effort */ }
    }
  }
  signal.throwIfAborted()
  if (producedToolCall) throw new Error('auto-review: reviewer produced a tool call')
  const failure = finishFailure(finish); if (failure !== undefined) throw new Error(`auto-review: ${failure}`)
  const text = order.map(index => partials.get(index)).filter((block): block is PartialBlock => block?.type === 'text').map(block => block.text).join('').trim()
  if (text === '') throw new Error('auto-review: reviewer produced no text')
  return text
}
export async function reviewEvidence(input: {
  llm: LlmLike; session: ReviewSession; requestSignal?: AbortSignal; lifecycleSignal?: AbortSignal
  evidence: unknown; config: ResolvedConfig
}): Promise<GuardianResult> {
  const { llm, session, requestSignal, lifecycleSignal, evidence, config } = input
  if (requestSignal?.aborted || lifecycleSignal?.aborted) return { status: 'aborted', failure: requestSignal?.aborted ? 'request-cancelled' : 'plugin-disposed' }
  const timeoutSignal = AbortSignal.timeout(config.timeoutMs)
  const signals = [timeoutSignal, requestSignal, lifecycleSignal].filter((item): item is AbortSignal => item !== undefined)
  const signal = signals.length === 1 ? signals[0] as AbortSignal : AbortSignal.any(signals)
  const startedAt = Date.now(); let route: { provider: string; model: string } | undefined
  try {
    route = resolveReviewRoute(config, session)
    const text = await collectReviewText(llm.stream({
      provider: route.provider, model: route.model, messages: [createReviewMessage(evidence)], system: REVIEW_SYSTEM_PROMPT,
      temperature: 0, maxTokens: config.maxOutputTokens, signal, sessionId: session.id,
    }), signal)
    signal.throwIfAborted(); const decision = parseAndEnforceDecision(text); signal.throwIfAborted()
    return { status: decision.allowed ? 'approved' : 'denied', decision, route, durationMs: Date.now() - startedAt }
  } catch (error: unknown) {
    if (requestSignal?.aborted || lifecycleSignal?.aborted) return {
      status: 'aborted', failure: requestSignal?.aborted ? 'request-cancelled' : 'plugin-disposed', route, durationMs: Date.now() - startedAt,
    }
    const timedOut = timeoutSignal.aborted
    return { status: timedOut ? 'timedOut' : 'failed', failure: timedOut ? 'review-timeout' : 'review-failed',
      error: error instanceof Error ? error.message : String(error), route, durationMs: Date.now() - startedAt }
  }
}

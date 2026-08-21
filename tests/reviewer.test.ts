import { test } from 'vitest'
import assert from 'node:assert/strict'
import { reviewEvidence } from '../src/reviewer.js'
import { resolveConfig } from '../src/config.js'

const session = { id: 'session-1', requestHeader: () => ({ config: { provider: 'p', model: 'm' } }) }
const evidence = { planned_action: { tool: 'bash' } }

function llmWith(chunks, capture = () => {}) {
  return {
    stream(options) {
      capture(options)
      return (async function* () {
        for (const chunk of chunks) yield chunk
      })()
    },
  }
}

test('reviewer accepts a low-risk JSON response and sends no tools', async () => {
  let options
  const result = await reviewEvidence({
    llm: llmWith([
      { type: 'text-delta', index: 0, text: '{"outcome":"allow"}' },
      { type: 'finish', reason: { kind: 'stop' } },
    ], value => { options = value }),
    session,
    evidence,
    config: resolveConfig({}),
  })
  assert.equal(result.status, 'approved')
  assert.equal(options.provider, 'p')
  assert.equal(options.model, 'm')
  assert.equal(options.tools, undefined)
  assert.equal(options.temperature, 0)
  assert.equal(options.sessionId, 'session-1')
})

test('reviewer rejects model denial, tool calls, and terminal errors', async () => {
  const denied = await reviewEvidence({
    llm: llmWith([{ type: 'block-end', index: 0, block: { type: 'text', text: '{"risk_level":"high","user_authorization":"unknown","outcome":"deny","rationale":"unsafe"}' } }, { type: 'finish', reason: { kind: 'stop' } }]),
    session,
    evidence,
    config: resolveConfig({}),
  })
  assert.equal(denied.status, 'denied')
  assert.equal(denied.decision.risk_level, 'high')

  const toolCall = await reviewEvidence({
    llm: llmWith([{ type: 'block-start', index: 0, blockType: 'tool-call' }, { type: 'finish', reason: { kind: 'tool-calls' } }]),
    session,
    evidence,
    config: resolveConfig({}),
  })
  assert.equal(toolCall.status, 'failed')
  assert.equal(toolCall.failure, 'review-failed')

  const failed = await reviewEvidence({
    llm: llmWith([{ type: 'finish', reason: { kind: 'error', error: { message: 'provider failed', code: 'X' } } }]),
    session,
    evidence,
    config: resolveConfig({}),
  })
  assert.equal(failed.status, 'failed')
})

test('missing reviewer route reports unavailable instead of throwing', async () => {
  const result = await reviewEvidence({
    llm: llmWith([]),
    session: { id: 'session-no-route', requestHeader: () => undefined },
    evidence,
    config: resolveConfig({}),
  })
  assert.equal(result.status, 'failed')
  assert.equal(result.failure, 'review-failed')
})

test('request cancellation wins over review failure', async () => {
  const controller = new AbortController()
  controller.abort()
  const result = await reviewEvidence({
    llm: llmWith([]),
    session,
    requestSignal: controller.signal,
    evidence,
    config: resolveConfig({}),
  })
  assert.equal(result.status, 'aborted')
})

test('non-cooperative reviewer iterator cannot block timeout', async () => {
  const llm = {
    stream() {
      return {
        [Symbol.asyncIterator]() { return this },
        next() { return new Promise(() => {}) },
        return() { return new Promise(() => {}) },
      }
    },
  }
  const result = await reviewEvidence({
    llm, session, evidence, config: { ...resolveConfig({}), timeoutMs: 5 },
  })
  assert.equal(result.status, 'timedOut')
  assert.equal(result.failure, 'review-timeout')
})

test('review timeout fails closed', async () => {
  const llm = {
    stream(options) {
      return (async function* () {
        await new Promise((resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
        })
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const result = await reviewEvidence({
    llm,
    session,
    evidence,
    config: { ...resolveConfig({}), timeoutMs: 5 },
  })
  assert.equal(result.status, 'timedOut')
  assert.equal(result.failure, 'review-timeout')
})

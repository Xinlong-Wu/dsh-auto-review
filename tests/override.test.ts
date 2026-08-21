import { test } from 'vitest'
import assert from 'node:assert/strict'
import { requestManualOverride } from '../src/override.js'
import { resolveConfig } from '../src/config.js'

const target = {
  summary: 'bash command requires review',
  arguments: { command: 'rm -rf output' },
}
const guardian = { status: 'denied', riskLevel: 'high', userAuthorization: 'unknown', rationale: 'destructive command' }
const request = { agent: { id: 'a' }, signal: new AbortController().signal }

function serviceWith(selected, capture = () => {}) {
  return {
    async ask(input) {
      capture(input)
      return { answers: [{ id: input.questions[0].id, selected }] }
    },
  }
}

test('exact human approval overrides one Guardian denial', async () => {
  let input
  const result = await requestManualOverride({
    service: serviceWith(['仍然批准一次'], value => { input = value }),
    request, lifecycleSignal: new AbortController().signal, reviewId: 'r1', target, guardian,
    config: resolveConfig({ manualOverride: 'denied-and-unavailable' }),
  })
  assert.equal(result.outcome, 'approved')
  assert.match(input.questions[0].detail, /rm -rf output/)
})

test('denial, malformed consent, and absent service stay closed', async () => {
  const config = resolveConfig({ manualOverride: 'denied-and-unavailable' })
  const rejected = await requestManualOverride({
    service: serviceWith(['保持拒绝']), request, lifecycleSignal: new AbortController().signal,
    reviewId: 'r2', target, guardian, config,
  })
  assert.equal(rejected.outcome, 'rejected')

  const malformed = await requestManualOverride({
    service: serviceWith(['仍然批准一次', '保持拒绝']), request, lifecycleSignal: new AbortController().signal,
    reviewId: 'r3', target, guardian, config,
  })
  assert.equal(malformed.outcome, 'rejected')

  const absent = await requestManualOverride({
    service: undefined, request, lifecycleSignal: new AbortController().signal,
    reviewId: 'r4', target, guardian, config,
  })
  assert.equal(absent.outcome, 'no-service')
})

test('delegated caller and cancellation never become approval', async () => {
  const delegated = await requestManualOverride({
    service: { ask: async () => { const error = new Error('child'); error.code = 'DELEGATED_CALLER'; throw error } },
    request, lifecycleSignal: new AbortController().signal, reviewId: 'r5', target, guardian,
    config: resolveConfig({ manualOverride: 'denied-and-unavailable' }),
  })
  assert.equal(delegated.outcome, 'not-live-root')

  const controller = new AbortController()
  controller.abort()
  const cancelled = await requestManualOverride({
    service: serviceWith(['仍然批准一次']), request, lifecycleSignal: controller.signal,
    reviewId: 'r6', target, guardian,
    config: resolveConfig({ manualOverride: 'denied-and-unavailable' }),
  })
  assert.equal(cancelled.outcome, 'cancelled')
})

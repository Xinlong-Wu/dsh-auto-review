import { test } from 'vitest'
import assert from 'node:assert/strict'
import { requestManualOverride } from '../src/override.js'
import { resolveConfig } from '../src/config.js'

const target = {
  kind: 'shell-execution',
  summary: 'bash command requires review',
  arguments: { command: 'rm -rf output' },
}
const guardian = { status: 'denied' }

function input(requestApproval, overrides = {}) {
  return {
    requestApproval,
    requestSignal: new AbortController().signal,
    lifecycleSignal: new AbortController().signal,
    target,
    guardian,
    config: resolveConfig({ manualOverride: 'denied-and-unavailable' }),
    ...overrides,
  }
}

test('standard allowed-once approval overrides exactly one Guardian denial', async () => {
  let requests = 0
  let awaiting = 0
  const result = await requestManualOverride(input(async () => {
    requests += 1
    return 'allowed-once'
  }, { onAwaitingApproval: () => { awaiting += 1 } }))
  assert.deepEqual(result, { requested: true, outcome: 'approved' })
  assert.equal(requests, 1)
  assert.equal(awaiting, 1)
})

test('standard rejection and unavailable answerer remain closed', async () => {
  const rejected = await requestManualOverride(input(async () => 'rejected'))
  assert.deepEqual(rejected, { requested: true, outcome: 'rejected' })

  const unavailable = await requestManualOverride(input(async () => 'unavailable'))
  assert.deepEqual(unavailable, { requested: true, outcome: 'unavailable' })

  const disabled = await requestManualOverride(input(async () => 'allowed-once', {
    config: resolveConfig({ manualOverride: 'never' }),
  }))
  assert.deepEqual(disabled, { requested: false, outcome: 'not-configured' })
})

test('cancellation, failures, and missing exact generic actions never approve', async () => {
  const controller = new AbortController()
  controller.abort()
  const cancelled = await requestManualOverride(input(async () => 'allowed-once', {
    lifecycleSignal: controller.signal,
  }))
  assert.deepEqual(cancelled, { requested: false, outcome: 'cancelled' })

  const failed = await requestManualOverride(input(async () => { throw new Error('transport failed') }))
  assert.deepEqual(failed, { requested: true, outcome: 'failed' })

  const missing = await requestManualOverride(input(async () => 'allowed-once', {
    target: { kind: 'extension-permission', hasExactCall: false },
  }))
  assert.deepEqual(missing, { requested: false, outcome: 'missing-exact-action' })
})

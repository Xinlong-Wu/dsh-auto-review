import { test } from 'vitest'
import assert from 'node:assert/strict'
import { orchestrateReview } from '../src/orchestrator.js'
import { resolveConfig } from '../src/config.js'

function fixture(response = '{"outcome":"allow"}') {
  const events = [
    { type: 'user/message', seq: 0, data: { id: 'u', source: { kind: 'user' }, content: [{ type: 'text', text: 'fetch docs' }] } },
    { type: 'tool/call', seq: 1, data: { callId: 'c', name: 'web_fetch', arguments: '{"url":"https://example.com"}' } },
  ]
  const appended = []
  const liveUpdates = []
  const session = {
    id: 's', header: { cwd: '/workspace' }, events,
    append(type, data) { appended.push([type, data]); return { type, seq: events.length + appended.length - 1, time: Date.now(), data } },
    requestHeader: () => ({ config: { provider: 'p', model: 'm' } }),
  }
  const observed = []
  const ctx = {
    llm: { stream: () => (async function* () {
      yield { type: 'text-delta', index: 0, text: response }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })() },
    sandboxPolicy: { resolve: () => ({ mode: 'read-only', workspaceRoot: '/workspace' }) },
    events: { dispatch: (_mode, args) => [payload => { observed.push([args[0], payload]) }] },
    logger: { warn() {} },
  }
  const request = {
    agent: { id: 'a', session }, callId: 'c', toolName: 'web_fetch',
    reason: 'Auto-review proactive check: token', signal: new AbortController().signal,
  }
  const target = {
    kind: 'network-access', sessionId: 's', callId: 'c', rootCallId: 'c', toolName: 'web_fetch',
    cwd: '/workspace', workspaceRoot: '/workspace', arguments: { url: 'https://example.com' },
    argumentsBytes: 29, argumentsSha256: 'hash', networkTargets: [{ protocol: 'https', host: 'example.com', port: 443 }],
    summary: 'web_fetch outbound network request',
  }
  return { ctx, request, target, observed, appended, liveUpdates, live: { publish(update) { liveUpdates.push(update) } } }
}

test('orchestrator emits one live pair and persists one final allow record', async () => {
  const value = fixture()
  const records = []
  const result = await orchestrateReview({
    ...value,
    config: resolveConfig({ auditEnabled: true, manualOverride: 'never', trajectoryEnabled: true }),
    lifecycleSignal: new AbortController().signal,
    audit: { async append(record) { records.push(record); return { persisted: true, disabled: false, path: '/audit' } } },
    requestApproval: async () => 'rejected',
  })
  assert.equal(result.approvalOutcome, 'allowed-once')
  assert.equal(records.length, 1)
  assert.equal(records[0].type, 'auto-review/final')
  assert.deepEqual(value.observed.map(entry => entry[0]), ['auto-review/started', 'auto-review/completed'])
  assert.equal(value.observed[1][1].auditPersisted, true)
  assert.deepEqual(value.appended, [])
  assert.deepEqual(value.liveUpdates.map(update => update.kind), ['start', 'end'])
  assert.equal(value.liveUpdates[0].data.trajectoryEnabled, true)
  assert.equal('rationale' in value.liveUpdates[1].data, false)
  assert.equal(value.liveUpdates[1].data.guardianReason, null)
  assert.equal('arguments' in value.liveUpdates[0].data, false)
})

test('audit failure converts an automated grant to unavailable', async () => {
  const value = fixture()
  const result = await orchestrateReview({
    ...value,
    config: resolveConfig({ auditEnabled: true, manualOverride: 'never' }),
    lifecycleSignal: new AbortController().signal,
    audit: { async append() { throw new Error('disk full') } },
    requestApproval: async () => 'rejected',
  })
  assert.equal(result.approvalOutcome, 'unavailable')
  assert.equal(result.record.finalOutcome, 'unavailable')
  assert.equal(value.observed[1][1].auditPersisted, false)
  assert.equal(value.observed[1][1].auditFailure, 'audit-write-failed')
})

test('manual approval preserves Guardian denial and still audits before allow', async () => {
  const value = fixture('{"risk_level":"high","user_authorization":"unknown","outcome":"deny","rationale":"network risk"}')
  let appendFinished = false
  const result = await orchestrateReview({
    ...value,
    config: resolveConfig({ auditEnabled: true, manualOverride: 'denied-only' }),
    lifecycleSignal: new AbortController().signal,
    audit: { async append(record) { assert.equal(record.guardian.status, 'denied'); appendFinished = true; return { persisted: true, disabled: false, path: '/audit' } } },
    requestApproval: async () => 'allowed-once',
  })
  assert.equal(appendFinished, true)
  assert.equal(result.approvalOutcome, 'allowed-once')
  assert.equal(result.guardian.status, 'denied')
  assert.equal(result.manualOverride.outcome, 'approved')
  assert.equal(result.record.decisionSource, 'manual-override')
  assert.deepEqual(value.appended, [])
  assert.deepEqual(value.liveUpdates.map(update => update.kind), ['start', 'status', 'end'])
  assert.equal(value.liveUpdates[1].data.phase, 'awaiting-manual-approval')
  assert.equal(value.liveUpdates[2].data.guardianReason, 'network risk')
})

test('throwing and rejecting observers cannot alter the approval result', async () => {
  const value = fixture()
  value.ctx.events.dispatch = () => [
    () => { throw new Error('observer throw') },
    async () => { throw new Error('observer reject') },
  ]
  const result = await orchestrateReview({
    ...value,
    config: resolveConfig({ auditEnabled: false, manualOverride: 'never' }),
    lifecycleSignal: new AbortController().signal,
    audit: { async append() { return { persisted: false, disabled: true, path: null } } },
    requestApproval: async () => 'rejected',
  })
  assert.equal(result.approvalOutcome, 'allowed-once')
})

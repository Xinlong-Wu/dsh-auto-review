import { test } from 'vitest'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { apply } from '../src/index.js'

function makeSession() {
  return {
    id: 'session-1',
    header: { cwd: '/workspace' },
    events: [
      { type: 'user/message', seq: 0, data: { id: 'u0', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '读取公开文档' }] } },
      { type: 'tool/call', seq: 1, data: { turn: 1, step: 1, callId: 'call-1', name: 'bash', arguments: '{"command":"curl https://example.com","sandbox_permissions":"danger-full-access","justification":"read public docs"}' } },
    ],
    append(type, data) { const event = { type, seq: this.events.length, time: Date.now(), data }; this.events.push(event); return event },
    requestHeader: () => ({ config: { provider: 'p', model: 'm' } }),
  }
}

async function makeContext({ preset = 'auto-review', response = '{"outcome":"allow"}', services = {}, config = {} } = {}) {
  const handlers = new Map()
  let optionalSettings
  const logs = []
  const disposers = []
  let liveHub
  let liveRemoteConfig
  const sessions = new Map()
  const ctx = {
    llm: {
      stream: () => (async function* () {
        yield { type: 'text-delta', index: 0, text: response }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })(),
    },
    permissionPresets: { current: () => preset },
    sessions: { get: id => sessions.get(String(id)) },
    sandboxPolicy: { resolve: () => ({ mode: 'read-only', workspaceRoot: '/workspace' }) },
    events: { dispatch: () => [] },
    get: name => services[name],
    async plugin(_service, config) { liveHub = config.hub; liveRemoteConfig = config },
    effect(installer) { const disposer = installer(); disposers.push(disposer); return disposer },
    inject(deps, callback) { if (deps[0] === 'settings') optionalSettings = callback },
    on(name, handler, options) {
      if (name === 'approval/request' || name === 'tools/pre-execute') assert.deepEqual(options, { prepend: true })
      handlers.set(name, handler)
      return () => handlers.delete(name)
    },
    logger: {
      info: (...args) => logs.push(['info', ...args]),
      warn: (...args) => logs.push(['warn', ...args]),
      error: (...args) => logs.push(['error', ...args]),
    },
  }
  await apply(ctx, { auditEnabled: false, manualOverride: 'never', ...config })
  return { ctx, handlers, optionalSettings: () => optionalSettings, logs, disposers, liveHub, liveRemoteConfig, sessions }
}

function request(session = makeSession()) {
  const notices = []
  return {
    value: {
      agent: { id: 'agent-1', session, inject: message => notices.push(message) },
      callId: 'call-1',
      toolName: 'bash',
      reason: 'escalate sandbox to danger-full-access: read public docs',
    },
    notices,
  }
}

test('non-auto-review presets delegate to the next answerer', async () => {
  const harness = await makeContext({ preset: 'workspace-write' })
  const item = request()
  let delegated = 0
  const outcome = await harness.handlers.get('approval/request')(item.value, async () => { delegated += 1; return 'allowed-once' })
  assert.equal(outcome, 'allowed-once')
  assert.equal(delegated, 1)
})

test('persisted-card recovery requires a materialized Auto Review session', async () => {
  const enabled = await makeContext()
  const session = makeSession()
  enabled.sessions.set(session.id, session)
  assert.equal(enabled.liveRemoteConfig.enabled(session.id), true)
  assert.equal(enabled.liveRemoteConfig.enabled('missing'), false)

  const disabled = await makeContext({ preset: 'workspace-write' })
  disabled.sessions.set(session.id, session)
  assert.equal(disabled.liveRemoteConfig.enabled(session.id), false)
  assert.equal(await disabled.liveRemoteConfig.restore(session.id), undefined)
})

test('Host recovery converts the latest persisted audit record into a completed card', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dsh-auto-review-restore-'))
  const auditPath = path.join(directory, 'audit.jsonl')
  await writeFile(auditPath, `${JSON.stringify({
    schemaVersion: 1, type: 'auto-review/final', reviewId: 'persisted', sessionId: 'session-1', callId: 'call-1',
    toolName: 'bash', target: { kind: 'shell-execution', summary: 'run tests' }, startedAt: 10, completedAt: 20, durationMs: 10,
    guardian: { status: 'denied', rationale: 'Authorization: secret', riskLevel: 'high', userAuthorization: 'unknown', failure: null },
    manualOverride: { requested: true, outcome: 'approved' }, finalOutcome: 'allowed-once', decisionSource: 'manual-override',
  })}\n`, { mode: 0o600 })
  const harness = await makeContext({ config: { auditEnabled: true, auditPath } })
  const session = makeSession()
  harness.sessions.set(session.id, session)
  const updates = await harness.liveRemoteConfig.restore(session.id)
  assert.deepEqual(updates.map(update => update.kind), ['start', 'end'])
  assert.equal(updates[1].data.guardianReason, 'Authorization: [redacted]')
})

test('generic approvals are reviewed in auto-review mode', async () => {
  const harness = await makeContext()
  const item = request()
  item.value.reason = 'approve a non-sandbox hook'
  let delegated = 0
  const outcome = await harness.handlers.get('approval/request')(item.value, async () => { delegated += 1; return 'rejected' })
  assert.equal(outcome, 'allowed-once')
  assert.equal(delegated, 0)
})

test('sandbox allow short-circuits the human answerer', async () => {
  const harness = await makeContext()
  const item = request()
  let delegated = 0
  const outcome = await harness.handlers.get('approval/request')(item.value, async () => { delegated += 1; return 'rejected' })
  assert.equal(outcome, 'allowed-once')
  assert.equal(delegated, 0)
  assert.equal(item.notices.length, 0)
})

test('Guardian denial uses the standard allow-once answerer without duplicate notices', async () => {
  const harness = await makeContext({
    response: '{"risk_level":"high","user_authorization":"unknown","outcome":"deny","rationale":"command contains secret ABC"}',
    config: { manualOverride: 'denied-only' },
  })
  const item = request()
  harness.liveHub.open(item.value.agent.session.id, 'plugin-test-watcher')
  let delegated = 0
  const outcome = await harness.handlers.get('approval/request')(item.value, async () => { delegated += 1; return 'allowed-once' })
  assert.equal(outcome, 'allowed-once')
  assert.equal(delegated, 1)
  assert.equal(item.notices.length, 0)
  assert.deepEqual(item.value.agent.session.events.map(event => event.type), ['user/message', 'tool/call'])
  const updates = harness.liveHub.poll(item.value.agent.session.id, 'plugin-test-watcher').updates
  assert.deepEqual(updates.map(update => update.kind), ['start', 'status', 'end'])
  assert.equal('rationale' in updates[2].data, false)
  assert.equal(updates[2].data.guardianReason, 'command contains secret [redacted]')
  assert.doesNotMatch(JSON.stringify(updates[2].data), /ABC/)
})

test('disposing the plugin aborts and drains an active review', async () => {
  const harness = await makeContext()
  harness.ctx.llm.stream = options => (async function* () {
    await new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }))
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
  const item = request()
  const pending = harness.handlers.get('approval/request')(item.value, async () => 'allowed-once')
  await harness.disposers[0]()
  assert.equal(await pending, 'cancelled')
  assert.equal(item.notices.length, 0)
})

test('missing exact sandbox action identity fails closed without delegation', async () => {
  const harness = await makeContext()
  const item = request()
  item.value.callId = undefined
  let delegated = 0
  const outcome = await harness.handlers.get('approval/request')(item.value, async () => { delegated += 1; return 'allowed-once' })
  assert.equal(outcome, 'unavailable')
  assert.equal(delegated, 0)
  assert.equal(item.notices.length, 1)
  assert.doesNotMatch(item.notices[0].content[0].text, /callId|arguments/)
})

test('pre-execute preserves downstream denial and avoids pending approval', async () => {
  const harness = await makeContext()
  const session = makeSession()
  const exec = {
    agent: { id: 'agent-1', session }, callId: 'network-1', rootCallId: 'network-1', name: 'web_search',
    arguments: { queries: ['current docs'] }, signal: new AbortController().signal,
  }
  const decision = await harness.handlers.get('tools/pre-execute')(exec, async () => ({ kind: 'deny', reason: 'other policy' }))
  assert.deepEqual(decision, { kind: 'deny', reason: 'other policy' })
})

test('proactive ask correlates exactly to its approval request', async () => {
  const harness = await makeContext()
  const session = makeSession()
  session.events.push({ type: 'tool/call', seq: 2, data: { callId: 'network-1', name: 'web_search', arguments: '{"queries":["current docs"]}' } })
  const agent = { id: 'agent-1', session, inject() {} }
  const exec = {
    agent, callId: 'network-1', rootCallId: 'network-1', name: 'web_search',
    arguments: { queries: ['current docs'] }, signal: new AbortController().signal,
  }
  const pre = await harness.handlers.get('tools/pre-execute')(exec, async () => ({ kind: 'allow' }))
  assert.equal(pre.kind, 'ask')
  assert.match(pre.reason, /^Auto Review required: network operation through web_search/)
  const mismatched = await harness.handlers.get('approval/request')({
    agent, callId: 'network-1', toolName: 'web_search', reason: pre.reason, signal: new AbortController().signal,
  }, async () => 'allowed-once')
  assert.equal(mismatched, 'unavailable')
  const outcome = await harness.handlers.get('approval/request')({
    agent, callId: 'network-1', toolName: 'web_search', reason: pre.reason, signal: exec.signal,
  }, async () => 'rejected')
  assert.equal(outcome, 'allowed-once')
  const replay = await harness.handlers.get('approval/request')({
    agent, callId: 'network-1', toolName: 'web_search', reason: pre.reason, signal: exec.signal,
  }, async () => 'allowed-once')
  assert.equal(replay, 'unavailable')
})

test('sandbox retry is not proactively reviewed twice', async () => {
  const harness = await makeContext()
  const session = makeSession()
  const exec = {
    agent: { id: 'agent-1', session }, callId: 'call-1', rootCallId: 'call-1', name: 'bash',
    arguments: { command: 'curl https://example.com', sandbox_permissions: 'danger-full-access', justification: 'read public docs' },
    signal: new AbortController().signal,
  }
  const decision = await harness.handlers.get('tools/pre-execute')(exec, async () => ({ kind: 'allow' }))
  assert.deepEqual(decision, { kind: 'allow' })
})

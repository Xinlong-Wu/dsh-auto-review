import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'

function makeSession() {
  return {
    id: 'session-1',
    header: { cwd: '/workspace' },
    events: [
      { type: 'user/message', seq: 0, data: { id: 'u0', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '读取公开文档' }] } },
      { type: 'tool/call', seq: 1, data: { turn: 1, step: 1, callId: 'call-1', name: 'bash', arguments: '{"command":"curl https://example.com","sandbox_permissions":"danger-full-access","justification":"read public docs"}' } },
    ],
    requestHeader: () => ({ config: { provider: 'p', model: 'm' } }),
  }
}

function makeContext({ preset = 'auto-review', response = '{"outcome":"allow"}' } = {}) {
  let approvalHandler
  let optionalSettings
  const logs = []
  const ctx = {
    llm: {
      stream: () => (async function* () {
        yield { type: 'text-delta', index: 0, text: response }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })(),
    },
    permissionPresets: { current: () => preset },
    sandboxPolicy: { resolve: () => ({ mode: 'read-only', workspaceRoot: '/workspace' }) },
    effect(installer) { return installer() },
    inject(deps, callback) {
      if (deps[0] === 'settings') optionalSettings = callback
    },
    on(name, handler, options) {
      assert.equal(name, 'approval/request')
      assert.deepEqual(options, { prepend: true })
      approvalHandler = handler
      return () => { approvalHandler = undefined }
    },
    logger: { info: (...args) => logs.push(args) },
  }
  apply(ctx, {})
  return { ctx, handler: () => approvalHandler, optionalSettings: () => optionalSettings, logs }
}

function request(session = makeSession()) {
  const notices = []
  return {
    value: {
      agent: { session, inject: message => notices.push(message) },
      callId: 'call-1',
      toolName: 'bash',
      reason: 'escalate sandbox to danger-full-access: read public docs',
    },
    notices,
  }
}

test('non-auto-review presets delegate to the next answerer', async () => {
  const harness = makeContext({ preset: 'workspace-write' })
  const item = request()
  let delegated = 0
  const outcome = await harness.handler()(item.value, async () => { delegated += 1; return 'allowed-once' })
  assert.equal(outcome, 'allowed-once')
  assert.equal(delegated, 1)
})

test('generic approvals still delegate to the human answerer', async () => {
  const harness = makeContext()
  const item = request()
  item.value.reason = 'approve a non-sandbox hook'
  let delegated = 0
  const outcome = await harness.handler()(item.value, async () => { delegated += 1; return 'allowed-once' })
  assert.equal(outcome, 'allowed-once')
  assert.equal(delegated, 1)
})

test('auto-review allow short-circuits the human answerer', async () => {
  const harness = makeContext()
  const item = request()
  let delegated = 0
  const outcome = await harness.handler()(item.value, async () => { delegated += 1; return 'rejected' })
  assert.equal(outcome, 'allowed-once')
  assert.equal(delegated, 0)
  assert.equal(item.notices.length, 0)
})

test('auto-review denial injects only an enum-based notice', async () => {
  const harness = makeContext({ response: '{"risk_level":"high","user_authorization":"unknown","outcome":"deny","rationale":"command contains secret ABC"}' })
  const item = request()
  const outcome = await harness.handler()(item.value, async () => 'allowed-once')
  assert.equal(outcome, 'rejected')
  assert.equal(item.notices.length, 1)
  assert.match(item.notices[0].content[0].text, /risk: high, authorization: unknown/)
  assert.doesNotMatch(item.notices[0].content[0].text, /secret ABC/)
})

test('disposing the plugin aborts and drains an active review', async () => {
  let handler
  let dispose
  const ctx = {
    llm: {
      stream(options) {
        return (async function* () {
          await new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }))
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    },
    permissionPresets: { current: () => 'auto-review' },
    sandboxPolicy: { resolve: () => ({ mode: 'read-only', workspaceRoot: '/workspace' }) },
    logger: { info() {} },
    effect(installer) { dispose = installer() },
    inject() {},
    on(_name, callback) { handler = callback },
  }
  apply(ctx, { provider: 'p', model: 'm' })
  const item = request()
  const pending = handler(item.value, async () => 'allowed-once')
  await dispose()
  assert.equal(await pending, 'cancelled')
  assert.equal(item.notices.length, 0)
})

test('missing exact action identity fails closed without delegation', async () => {
  const harness = makeContext()
  const item = request()
  item.value.callId = undefined
  let delegated = 0
  const outcome = await harness.handler()(item.value, async () => { delegated += 1; return 'allowed-once' })
  assert.equal(outcome, 'unavailable')
  assert.equal(delegated, 0)
  assert.equal(item.notices.length, 1)
})

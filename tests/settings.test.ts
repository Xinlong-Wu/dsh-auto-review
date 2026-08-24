import { test } from 'vitest'
import assert from 'node:assert/strict'
import { apply } from '../src/index.js'

function makeSession() {
  return {
    id: 's', header: { cwd: '/w' }, requestHeader: () => undefined,
    events: [
      { type: 'user/message', seq: 0, data: { id: 'u0', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'inspect' }] } },
      { type: 'tool/call', seq: 1, data: { turn: 1, step: 1, callId: 'c', name: 'bash', arguments: '{"sandbox_permissions":"danger-full-access","justification":"inspect public docs"}' } },
    ],
    append(type, data) { const event = { type, seq: this.events.length, time: Date.now(), data }; this.events.push(event); return event },
  }
}

function responseStream() {
  return (async function* () {
    yield { type: 'text-delta', index: 0, text: '{"outcome":"allow"}' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
}

test('optional settings owns live config and restores base on disposal', async () => {
  let optionalCallback
  const handlers = new Map()
  const routes = []
  const ctx = {
    llm: { stream: options => { routes.push([options.provider, options.model]); return responseStream() } },
    permissionPresets: { current: () => 'auto-review' },
    sandboxPolicy: { resolve: () => ({ mode: 'read-only', workspaceRoot: '/w' }) },
    logger: { info() {}, warn() {}, error() {} },
    events: { dispatch: () => [] },
    get: () => undefined,
    async plugin() {},
    effect(installer) { return installer() },
    inject(_deps, callback) { optionalCallback = callback },
    on(name, callback) { handlers.set(name, callback) },
  }
  await apply(ctx, { provider: 'base', model: 'm', auditEnabled: false, manualOverride: 'never' })

  let watcher
  let effectDisposer
  const scope = {
    get: () => ({ route: { provider: 'settings', model: 'm' }, timeoutMs: 30000, maxOutputTokens: 600, maxEvidenceBytes: 131072, maxActionBytes: 32768, maxTranscriptEntries: 80, maxEntryBytes: 8192, auditEnabled: false, manualOverride: 'never' }),
    watch: callback => { watcher = callback; return () => { watcher = undefined } },
  }
  const settingsCtx = {
    settings: {
      register(ns, _schema, options) {
        assert.equal(ns, 'auto-review')
        assert.equal(options.applies, 'live')
        return scope
      },
    },
    effect(installer) { effectDisposer = installer() },
  }
  optionalCallback(settingsCtx)

  const request = { agent: { session: makeSession(), inject() {} }, callId: 'c', toolName: 'bash', reason: 'escalate sandbox to danger-full-access: inspect public docs' }
  await handlers.get('approval/request')(request, async () => 'rejected')
  watcher({ ...scope.get(), route: { provider: 'updated', model: 'm' } })
  await handlers.get('approval/request')(request, async () => 'rejected')
  effectDisposer()
  await handlers.get('approval/request')(request, async () => 'rejected')
  assert.deepEqual(routes, [['settings', 'm'], ['updated', 'm'], ['base', 'm']])
})

test('absence of settings does not prevent core activation', async () => {
  const handlers = new Map()
  const ctx = {
    llm: { stream: responseStream },
    permissionPresets: { current: () => 'auto-review' },
    sandboxPolicy: { resolve: () => ({ mode: 'read-only', workspaceRoot: '/w' }) },
    events: { dispatch: () => [] },
    get: () => undefined,
    async plugin() {},
    effect(installer) { return installer() },
    inject() {},
    on(name, callback) { handlers.set(name, callback) },
  }
  await apply(ctx, { provider: 'base', model: 'm', auditEnabled: false })
  assert.equal(typeof handlers.get('approval/request'), 'function')
  assert.equal(typeof handlers.get('tools/pre-execute'), 'function')
})

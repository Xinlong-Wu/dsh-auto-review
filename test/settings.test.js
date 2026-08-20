import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'

function makeSession() {
  return {
    id: 's', header: { cwd: '/w' }, requestHeader: () => undefined,
    events: [
      { type: 'user/message', seq: 0, data: { id: 'u0', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'inspect' }] } },
      { type: 'tool/call', seq: 1, data: { turn: 1, step: 1, callId: 'c', name: 'bash', arguments: '{"sandbox_permissions":"danger-full-access","justification":"inspect public docs"}' } },
    ],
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
  let handler
  const routes = []
  const ctx = {
    llm: { stream: options => { routes.push([options.provider, options.model]); return responseStream() } },
    permissionPresets: { current: () => 'auto-review' },
    sandboxPolicy: { resolve: () => ({ mode: 'read-only', workspaceRoot: '/w' }) },
    logger: { info() {} },
    effect(installer) { return installer() },
    inject(_deps, callback) { optionalCallback = callback },
    on(_name, callback) { handler = callback },
  }
  apply(ctx, { provider: 'base', model: 'm' })

  let watcher
  let effectDisposer
  const scope = {
    get: () => ({ route: { provider: 'settings', model: 'm' }, timeoutMs: 30000, maxOutputTokens: 600, maxEvidenceBytes: 131072, maxActionBytes: 32768, maxTranscriptEntries: 80, maxEntryBytes: 8192 }),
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
  await handler(request, async () => 'rejected')
  watcher({ ...scope.get(), route: { provider: 'updated', model: 'm' } })
  await handler(request, async () => 'rejected')
  effectDisposer()
  await handler(request, async () => 'rejected')
  assert.deepEqual(routes, [['settings', 'm'], ['updated', 'm'], ['base', 'm']])
})

test('absence of settings does not prevent core activation', () => {
  let handler
  const ctx = {
    llm: { stream: responseStream },
    permissionPresets: { current: () => 'auto-review' },
    sandboxPolicy: { resolve: () => ({ mode: 'read-only', workspaceRoot: '/w' }) },
    effect(installer) { return installer() },
    inject() {},
    on(_name, callback) { handler = callback },
  }
  apply(ctx, { provider: 'base', model: 'm' })
  assert.equal(typeof handler, 'function')
})

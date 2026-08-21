import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

async function loadClient() {
  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  let handoff
  const previous = globalThis.window
  globalThis.window = { __ModuleLoader__: { load(value) { handoff = value } } }
  try {
    new Function(source)()
  } finally {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  }
  const requested = []
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
  }
  const plugin = handoff.factory(name => {
    requested.push(name)
    if (name === 'react') return React
    throw new Error(`unexpected client require: ${name}`)
  })
  return { handoff, plugin, requested }
}

test('client artifact registers the expected module and only requires React', async () => {
  const { handoff, plugin, requested } = await loadClient()
  assert.equal(handoff.id, 'dsh-auto-review')
  assert.deepEqual(requested, ['react'])
  assert.deepEqual(plugin.inject, ['slots'])
})

test('client keeps settings optional and waits for the keyed slot', async () => {
  const { plugin } = await loadClient()
  let optionalDeps
  let optionalCallback
  plugin.apply({ inject(deps, callback) { optionalDeps = deps; optionalCallback = callback } })
  assert.deepEqual(optionalDeps, ['settingsScope'])

  const settings = {
    getSnapshot: () => ({ status: 'ready', value: {}, base: {}, user: {}, revision: 1, writable: true, mode: 'host' }),
    subscribe: () => () => {},
    async set() {},
    async unset() {},
  }
  let slotName
  let slotCallback
  const registrations = []
  const slots = {
    inject(name, callback) { slotName = name; slotCallback = callback },
    register(options, component) {
      registrations.push({ options, component })
      return () => { registrations.pop() }
    },
  }
  optionalCallback({
    settingsScope: { bind(spec) { assert.deepEqual(spec, { namespace: 'auto-review' }); return settings } },
    get(name) { assert.equal(name, 'slots'); return slots },
  })
  assert.equal(slotName, 'settings.plugin.item')
  assert.equal(registrations.length, 0)
  const dispose = slotCallback()
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].options.key, 'auto-review')
  assert.equal(registrations[0].options.inject().hooks.autoReviewSettings, settings)
  dispose()
  assert.equal(registrations.length, 0)
})

test('client save writes only changed fields and keeps the route atomic', async () => {
  const { plugin } = await loadClient()
  let optionalCallback
  plugin.apply({ inject(_deps, callback) { optionalCallback = callback } })
  const snapshot = {
    status: 'ready',
    value: { timeoutMs: 30000, maxOutputTokens: 600, maxEvidenceBytes: 131072, maxActionBytes: 32768, maxTranscriptEntries: 80, maxEntryBytes: 8192, reviewShell: true, reviewNetwork: true, reviewMcp: true, reviewGenericApproval: true, manualOverride: 'denied-and-unavailable', auditEnabled: true, auditDetail: 'summary', auditMaxBytes: 16777216, maxAuditRecordBytes: 262144 },
    base: { timeoutMs: 30000, maxOutputTokens: 600, maxEvidenceBytes: 131072, maxActionBytes: 32768, maxTranscriptEntries: 80, maxEntryBytes: 8192, reviewShell: true, reviewNetwork: true, reviewMcp: true, reviewGenericApproval: true, manualOverride: 'denied-and-unavailable', auditEnabled: true, auditDetail: 'summary', auditMaxBytes: 16777216, maxAuditRecordBytes: 262144 },
    user: {}, revision: 1, writable: true, mode: 'host',
  }
  const writes = []
  const settings = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    async set(field, value) { writes.push(['set', field, value]); snapshot.value[field] = value; snapshot.user[field] = value },
    async unset(field) { writes.push(['unset', field]); delete snapshot.user[field]; snapshot.value[field] = snapshot.base[field] },
  }
  let slotCallback
  const slots = {
    inject(_name, callback) { slotCallback = callback },
    register(options) { this.options = options; return () => {} },
  }
  optionalCallback({ settingsScope: { bind: () => settings }, get: () => slots })
  slotCallback()
  const save = slots.options.inject().save
  const draft = {
    provider: 'review-provider', model: 'review-model', timeoutMs: '30000', maxOutputTokens: '600',
    maxEvidenceBytes: '131072', maxActionBytes: '32768', maxTranscriptEntries: '80', maxEntryBytes: '8192',
    reviewShell: 'true', reviewNetwork: 'true', reviewMcp: 'true', reviewGenericApproval: 'true',
    manualOverride: 'denied-and-unavailable', auditEnabled: 'true', auditPath: '', auditDetail: 'summary',
    auditMaxBytes: '16777216', maxAuditRecordBytes: '262144',
  }
  await save(draft, [])
  assert.deepEqual(writes, [['set', 'route', { provider: 'review-provider', model: 'review-model' }]])

  writes.length = 0
  snapshot.value.reviewShell = false
  draft.auditDetail = 'full'
  await save(draft, [], ['auditDetail'])
  assert.deepEqual(writes, [['set', 'auditDetail', 'full']])
  assert.equal(snapshot.value.reviewShell, false)

  const normalSet = settings.set
  settings.set = async (field, value) => {
    if (field === 'maxActionBytes' && value === 64000) return
    return normalSet(field, value)
  }
  draft.maxEvidenceBytes = '65536'
  draft.maxActionBytes = '64000'
  await assert.rejects(save(draft, [], ['maxEvidenceBytes', 'maxActionBytes']), /did not land/)
  assert.equal(snapshot.value.maxEvidenceBytes, 131072)
  assert.equal(snapshot.value.maxActionBytes, 32768)
})

test('client tolerates settingsScope without slots', async () => {
  const { plugin } = await loadClient()
  let optionalCallback
  plugin.apply({ inject(_deps, callback) { optionalCallback = callback } })
  assert.doesNotThrow(() => optionalCallback({ settingsScope: { bind: () => ({}) }, get: () => undefined }))
})

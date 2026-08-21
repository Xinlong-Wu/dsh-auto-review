import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

async function loadClient(options = {}) {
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
  const states = []
  let stateIndex = 0
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) {
      const index = stateIndex++
      const initialValue = typeof initial === 'function' ? initial() : initial
      states[index] = Object.prototype.hasOwnProperty.call(options.stateOverrides ?? {}, index)
        ? options.stateOverrides[index]
        : initialValue
      return [states[index], update => { states[index] = typeof update === 'function' ? update(states[index]) : update }]
    },
    useEffect: () => {},
  }
  const plugin = handoff.factory(name => {
    requested.push(name)
    if (name === 'react') return React
    throw new Error(`unexpected client require: ${name}`)
  })
  return { handoff, plugin, requested, states }
}

function clientContext(inject) {
  return {
    inject,
    conversationEvents: { register: () => () => {} },
    slots: { inject: () => {} },
    effect(installer) { return installer() },
  }
}

function descendants(node) {
  if (node === null || node === undefined || typeof node !== 'object') return []
  const children = Array.isArray(node) ? node : node.children ?? []
  return [node, ...children.flatMap(descendants)]
}

function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (node === null || node === undefined || typeof node !== 'object') return ''
  return (Array.isArray(node) ? node : node.children ?? []).map(textOf).join('')
}

async function renderSettingsCard(snapshot, options = {}) {
  const loaded = await loadClient(options)
  let optionalCallback
  loaded.plugin.apply(clientContext((_deps, callback) => { optionalCallback = callback }))
  let slotCallback
  let registration
  const settings = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    async set() {},
    async unset() {},
  }
  const slots = {
    inject(_name, callback) { slotCallback = callback },
    register(slotOptions, component) { registration = { slotOptions, component }; return () => {} },
  }
  optionalCallback({ settingsScope: { bind: () => settings }, get: () => slots })
  slotCallback()
  const node = registration.component({
    useAutoReviewSettings: selector => selector(snapshot),
    save: registration.slotOptions.inject().save,
  })
  return { ...loaded, node }
}

test('client artifact registers the expected module and only requires React', async () => {
  const { handoff, plugin, requested } = await loadClient()
  assert.equal(handoff.id, 'dsh-auto-review')
  assert.deepEqual(requested, ['react'])
  assert.deepEqual(plugin.inject, ['slots', 'conversationEvents'])
})

test('client keeps settings optional and waits for the keyed slot', async () => {
  const { plugin } = await loadClient()
  let optionalDeps
  let optionalCallback
  plugin.apply(clientContext((deps, callback) => { optionalDeps = deps; optionalCallback = callback }))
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
  plugin.apply(clientContext((_deps, callback) => { optionalCallback = callback }))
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
  plugin.apply(clientContext((_deps, callback) => { optionalCallback = callback }))
  assert.doesNotThrow(() => optionalCallback({ settingsScope: { bind: () => ({}) }, get: () => undefined }))
})

test('expanded settings use two-line heading, single-column groups, conditional group resets, and switches', async () => {
  const base = {
    route: { provider: 'base-provider', model: 'base-model' },
    timeoutMs: 30000, maxOutputTokens: 600,
    maxEvidenceBytes: 131072, maxActionBytes: 32768, maxTranscriptEntries: 80, maxEntryBytes: 8192,
    reviewShell: true, reviewNetwork: true, reviewMcp: true, reviewGenericApproval: true,
    manualOverride: 'denied-and-unavailable', auditEnabled: true, auditPath: '', auditDetail: 'summary',
    auditMaxBytes: 16777216, maxAuditRecordBytes: 262144,
  }
  const inherited = await renderSettingsCard({
    status: 'ready', value: base, base, user: {}, revision: 1, writable: true, mode: 'host',
  }, { stateOverrides: { 6: true } })
  assert.equal(descendants(inherited.node).filter(node => node?.type === 'button' && textOf(node) === '重置为组合配置').length, 0)

  const value = { ...base, route: { provider: 'user-provider', model: 'user-model' }, reviewShell: false }
  const overridden = await renderSettingsCard({
    status: 'ready', value, base, user: { route: value.route, reviewShell: false }, revision: 2, writable: true, mode: 'host',
  }, { stateOverrides: { 6: true } })
  const header = overridden.node.children[0]
  const headText = header.children[0]
  assert.equal(headText.props.className, 'auto-review-settings-head-text')
  assert.deepEqual(headText.children.map(textOf), ['Auto Review', 'Guardian、人工单次审批和审计设置'])

  const groups = descendants(overridden.node).filter(node => node?.props?.className === 'auto-review-settings-group')
  assert.deepEqual(groups.map(group => textOf(group.children[0].children[0])), ['审查模型', '审查范围', '证据预算', '人工审批', '审计'])
  assert.equal(groups.every(group => group.children[1].props.className === 'auto-review-settings-group-fields'), true)
  const modelLabels = descendants(groups[0]).filter(node => node?.props?.className === 'auto-review-settings-label').map(textOf)
  assert.deepEqual(modelLabels.slice(0, 2), ['Provider', 'Model'])
  assert.doesNotMatch(textOf(groups[0]), /审查 Provider|审查 Model/)

  const resetButtons = descendants(overridden.node).filter(node => node?.type === 'button' && textOf(node) === '重置为组合配置')
  assert.equal(resetButtons.length, 2)
  const modelReset = descendants(groups[0]).find(node => node?.type === 'button' && textOf(node) === '重置为组合配置')
  modelReset.props.onClick()
  assert.equal(overridden.states[0].provider, 'base-provider')
  assert.equal(overridden.states[0].model, 'base-model')
  assert.deepEqual([...overridden.states[1]].sort(), ['maxOutputTokens', 'route', 'timeoutMs'])
  assert.deepEqual([...overridden.states[2]].sort(), ['maxOutputTokens', 'route', 'timeoutMs'])

  const scopeSwitches = descendants(groups[1]).filter(node => node?.props?.className === 'auto-review-settings-toggle')
  assert.equal(scopeSwitches.length, 4)
  assert.equal(scopeSwitches.every(node => descendants(node).some(child => child?.type === 'input' && child.props.type === 'checkbox')), true)
  assert.equal(scopeSwitches.every(node => descendants(node).some(child => child?.props?.className === 'auto-review-switch-track')), true)
})

test('settings and Guardian cards are collapsed by default', async () => {
  const { plugin } = await loadClient()
  let optionalCallback
  let guardianComponent
  const context = clientContext((_deps, callback) => { optionalCallback = callback })
  context.slots = {
    inject(name, callback) {
      if (name !== 'conversation.chat.node') return
      callback()
    },
    register(options, component) {
      if (options.key === 'auto-review') guardianComponent = component
      return () => {}
    },
  }
  plugin.apply(context)

  const snapshot = {
    status: 'ready', value: {}, base: {}, user: {}, revision: 1, writable: true, mode: 'host',
  }
  let settingsComponent
  let settingsOptions
  let slotCallback
  const settingsSlots = {
    inject(_name, callback) { slotCallback = callback },
    register(options, component) { settingsOptions = options; settingsComponent = component; return () => {} },
  }
  optionalCallback({
    settingsScope: { bind: () => ({ getSnapshot: () => snapshot, subscribe: () => () => {}, async set() {}, async unset() {} }) },
    get: () => settingsSlots,
  })
  slotCallback()
  const settingsNode = settingsComponent({
    useAutoReviewSettings: selector => selector(snapshot),
    save: settingsOptions.inject().save,
  })
  assert.equal(settingsNode.children[0].type, 'button')
  assert.equal(settingsNode.children[0].props['aria-expanded'], false)
  assert.equal(settingsNode.children[1], null)

  const guardianNode = guardianComponent({ node: { data: {
    start: { reviewId: 'r', toolName: 'bash', targetKind: 'shell-execution', targetSummary: 'format workspace', startedAt: 1 },
    startSeq: 1, phase: 'completed',
    end: { finalOutcome: 'allowed-once', decisionSource: 'automated', guardianStatus: 'approved', riskLevel: 'low', userAuthorization: 'explicit', manualOverrideStatus: 'not-needed', auditPersisted: true, auditDisabled: false, durationMs: 12 },
  } } })
  assert.equal(guardianNode.children[0].props['aria-expanded'], false)
  assert.equal(guardianNode.children[1], null)
})

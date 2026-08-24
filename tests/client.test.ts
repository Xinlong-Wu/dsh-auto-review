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
  const jsx = (type, props = {}, key) => {
    const { children, ...rest } = props
    return { type, props: { ...rest, ...(key === undefined ? {} : { key }) }, children: children === undefined ? [] : Array.isArray(children) ? children : [children] }
  }
  const plugin = handoff.factory(name => {
    requested.push(name)
    if (name === 'react') return React
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'Fragment' }
    throw new Error(`unexpected client require: ${name}`)
  })
  return { handoff, plugin, requested, states }
}

function clientContext(inject) {
  const remote = {
    async $mount() { return () => {} },
    autoReviewLive: {
      async open() { return { ok: true, value: { opened: true } } },
      async poll() { return { ok: true, value: { status: 'ready', updates: [] } } },
      async close() { return { ok: true, value: { closed: true } } },
    },
  }
  return {
    inject,
    remote,
    get(name) { return name === 'remote.autoReviewLive' ? remote.autoReviewLive : undefined },
    interval() { return () => {} },
    conversationEvents: { register: () => () => {} },
    slots: { inject: () => () => {}, register: () => () => {} },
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
  await loaded.plugin.apply(clientContext((_deps, callback) => { optionalCallback = callback }))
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

test('client artifact registers the expected module and TSX runtime dependencies', async () => {
  const { handoff, plugin, requested } = await loadClient()
  assert.equal(handoff.id, 'dsh-auto-review-plugin')
  assert.deepEqual(requested, ['react', 'react/jsx-runtime'])
  assert.deepEqual(plugin.inject, ['slots', 'remote', 'timer'])
})

test('production Client installs styles without enabling legacy presentation', async () => {
  const { plugin } = await loadClient()
  let appended
  const previous = globalThis.document
  globalThis.document = {
    getElementById() { return null },
    createElement(tag) {
      assert.equal(tag, 'style')
      return { id: '', dataset: {}, textContent: '', remove() {} }
    },
    head: { appendChild(style) { appended = style } },
  }
  try {
    await plugin.apply(clientContext(() => {}))
  } finally {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  }
  assert.equal(appended.id, 'dsh-auto-review-client-style')
  assert.equal(appended.dataset.plugin, 'dsh-auto-review')
  assert.match(appended.textContent, /\.auto-review-settings,.auto-review-card/)
  assert.match(appended.textContent, /\.auto-review-card\{[^}]*--dsh-composer-card-max-width/)
  assert.match(appended.textContent, /\.auto-review-card\{[^}]*background:var\(--dsw-specific-tip\)/)
})

test('production Client registers only the transient live dock, not legacy projections', async () => {
  const { plugin } = await loadClient()
  const slotNames = []
  const registrations = []
  let legacyDefinitions = 0
  const context = clientContext(() => {})
  context.conversationEvents = { register() { legacyDefinitions += 1; return () => {} } }
  context.slots = {
    inject(name, callback) { slotNames.push(name); if (name === 'conversation.input.dock') return callback(); return () => {} },
    register(options, component) { registrations.push({ options, component }); return () => {} },
  }
  await plugin.apply(context)
  assert.equal(legacyDefinitions, 0)
  assert.deepEqual(slotNames, ['conversation.input.dock'])
  assert.equal(registrations[0].options.id, 'auto-review-live')
})

test('live dock callbacks retain injected services after the plugin apply context ends', async () => {
  const { plugin } = await loadClient()
  const calls = []
  const live = {
    async open(sessionId, watcherId) { calls.push(['open', sessionId, watcherId]); return { ok: true, value: { opened: true } } },
    async poll(sessionId, watcherId) { calls.push(['poll', sessionId, watcherId]); return { ok: true, value: { status: 'ready', updates: [] } } },
    async close(sessionId, watcherId) { calls.push(['close', sessionId, watcherId]); return { ok: true, value: { closed: true } } },
  }
  const remote = { async $mount() { return () => {} }, autoReviewLive: live }
  let active = true
  let registration
  const context = clientContext(() => {})
  Object.defineProperty(context, 'remote', {
    get() {
      if (!active) throw new Error('cannot get remote outside apply')
      return remote
    },
  })
  context.get = name => name === 'remote.autoReviewLive' ? live : undefined
  context.slots = {
    inject(name, callback) { if (name === 'conversation.input.dock') callback(); return () => {} },
    register(options, component) { registration = { options, component }; return () => {} },
  }

  await plugin.apply(context)
  active = false
  const injected = registration.options.inject('session-b')
  await injected.openLiveReview('watcher-1')
  await injected.pollLiveReview('watcher-1')
  await injected.closeLiveReview('watcher-1')
  assert.deepEqual(calls, [
    ['open', 'session-b', 'watcher-1'],
    ['poll', 'session-b', 'watcher-1'],
    ['close', 'session-b', 'watcher-1'],
  ])
})

test('client keeps settings optional and waits for the keyed slot', async () => {
  const { plugin } = await loadClient()
  let optionalDeps
  let optionalCallback
  await plugin.apply(clientContext((deps, callback) => { optionalDeps = deps; optionalCallback = callback }))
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
  await plugin.apply(clientContext((_deps, callback) => { optionalCallback = callback }))
  const snapshot = {
    status: 'ready',
    value: { timeoutMs: 30000, maxOutputTokens: 600, maxEvidenceBytes: 131072, maxActionBytes: 32768, maxTranscriptEntries: 80, maxEntryBytes: 8192, reviewShell: true, reviewNetwork: true, reviewMcp: true, reviewGenericApproval: true, trajectoryEnabled: false, manualOverride: 'denied-and-unavailable', auditEnabled: true, auditDetail: 'summary', auditMaxBytes: 16777216, maxAuditRecordBytes: 262144 },
    base: { timeoutMs: 30000, maxOutputTokens: 600, maxEvidenceBytes: 131072, maxActionBytes: 32768, maxTranscriptEntries: 80, maxEntryBytes: 8192, reviewShell: true, reviewNetwork: true, reviewMcp: true, reviewGenericApproval: true, trajectoryEnabled: false, manualOverride: 'denied-and-unavailable', auditEnabled: true, auditDetail: 'summary', auditMaxBytes: 16777216, maxAuditRecordBytes: 262144 },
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
  await plugin.apply(clientContext((_deps, callback) => { optionalCallback = callback }))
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
  assert.doesNotMatch(textOf(overridden.node), /Trajectory|standalone tool/)
  assert.equal(scopeSwitches.every(node => descendants(node).some(child => child?.type === 'input' && child.props.type === 'checkbox')), true)
  assert.equal(scopeSwitches.every(node => descendants(node).some(child => child?.props?.className === 'auto-review-switch-track')), true)
})

test('native tool-view declaration reuses the shared card and gates Inspect by Trajectory', async () => {
  const { plugin } = await loadClient({ stateOverrides: { 0: true, 1: true } })
  const definitions = []
  const registrations = []
  let toolSetup
  const conversationEvents = {
    register(definition) {
      definitions.push(definition)
      return () => { const index = definitions.indexOf(definition); if (index >= 0) definitions.splice(index, 1) }
    },
  }
  const slots = {
    inject(name, callback) {
      if (name === 'conversation.chat.node') return callback()
      assert.equal(name, 'tool.call.toolview')
      toolSetup = callback
      return () => {}
    },
    register(options, component) {
      const registration = { options, component }
      registrations.push(registration)
      return () => { const index = registrations.indexOf(registration); if (index >= 0) registrations.splice(index, 1) }
    },
  }
  plugin.installAutoReviewPresentation({
    inject() {}, conversationEvents, slots,
    effect(installer) { return installer() },
  })
  assert.equal(definitions.some(definition => definition.kind === 'auto-review-fallback-chat'), true)
  assert.equal(registrations.some(registration => registration.options.key === 'auto-review'), true)

  const disposeNative = toolSetup()
  assert.equal(definitions.some(definition => definition.kind === 'auto-review-native-chat'), true)
  assert.equal(definitions.some(definition => definition.kind === 'auto-review-fallback-chat'), true)
  const toolRegistration = registrations.find(registration => registration.options.key === 'auto_review')
  const chatRegistration = registrations.find(registration => registration.options.key === 'auto-review')
  assert.ok(toolRegistration)
  assert.ok(chatRegistration)
  assert.equal(toolRegistration.component, chatRegistration.component)

  const inspect = () => {}
  const node = toolRegistration.component({
    block: { callId: 'auto-review:r', name: 'auto_review', argsRaw: JSON.stringify({ summary: 'format workspace', toolName: 'bash', targetKind: 'shell-execution', phase: 'reviewing', trajectoryEnabled: false }), turn: 1, step: 1, time: 1, callView: null, subCalls: [] },
    inspect,
  })
  assert.match(textOf(node), /Guardian Review/)
  assert.match(textOf(node), /format workspace/)
  const statusBadge = descendants(node).find(child => child?.props?.className === 'auto-review-badge')
  assert.ok(statusBadge)
  assert.equal(textOf(statusBadge), 'Reviewing')
  const bodyElement = descendants(node).find(child => child?.type?.name === 'AutoReviewBody')
  assert.ok(bodyElement)
  const body = bodyElement.type(bodyElement.props)
  assert.equal(body.props.className, 'auto-review-body')
  assert.equal(descendants(body).some(child => child?.props?.className === 'auto-review-inspect'), false)

  const inspectableNode = toolRegistration.component({
    block: { callId: 'auto-review:r2', name: 'auto_review', argsRaw: JSON.stringify({ summary: 'publish package', toolName: 'bash', targetKind: 'shell-execution', phase: 'reviewing', trajectoryEnabled: true }), turn: 1, step: 1, time: 1, callView: null, subCalls: [] },
    inspect,
  })
  const inspectableBodyElement = descendants(inspectableNode).find(child => child?.type?.name === 'AutoReviewBody')
  assert.ok(inspectableBodyElement)
  const inspectableBody = inspectableBodyElement.type(inspectableBodyElement.props)
  assert.equal(descendants(inspectableBody).some(child => child?.props?.className === 'auto-review-inspect'), true)

  disposeNative()
  assert.equal(definitions.some(definition => definition.kind === 'auto-review-native-chat'), false)
  assert.equal(definitions.some(definition => definition.kind === 'auto-review-fallback-chat'), true)
  assert.equal(registrations.some(registration => registration.options.key === 'auto-review'), true)
})

test('native keyed registration failure rolls back without leaking or suppressing fallback', async () => {
  const { plugin } = await loadClient()
  const definitions = []
  const registrations = []
  let toolSetup
  const conversationEvents = {
    register(definition) {
      definitions.push(definition)
      return () => { const index = definitions.indexOf(definition); if (index >= 0) definitions.splice(index, 1) }
    },
  }
  const slots = {
    inject(name, callback) {
      if (name === 'conversation.chat.node') return callback()
      toolSetup = callback
      return () => {}
    },
    register(options, component) {
      if (options.key === 'auto_review') throw new Error('occupied tool view key')
      const registration = { options, component }
      registrations.push(registration)
      return () => { const index = registrations.indexOf(registration); if (index >= 0) registrations.splice(index, 1) }
    },
  }
  plugin.installAutoReviewPresentation({ inject() {}, conversationEvents, slots, effect(installer) { return installer() } })
  assert.throws(() => toolSetup(), /occupied tool view key/)
  assert.equal(definitions.some(definition => definition.kind === 'auto-review-native-chat'), false)
  assert.equal(definitions.some(definition => definition.kind === 'auto-review-fallback-chat'), true)
  assert.equal(registrations.some(registration => registration.options.key === 'auto-review'), true)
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
  await plugin.apply(context)
  plugin.installAutoReviewPresentation(context)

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
  const renderedGuardian = guardianNode.type(guardianNode.props)
  assert.equal(renderedGuardian.children[0].props['aria-expanded'], false)
  const guardianBadge = descendants(renderedGuardian).find(child => child?.props?.className === 'auto-review-badge')
  assert.ok(guardianBadge)
  assert.equal(textOf(guardianBadge), 'Approved')
  assert.equal(renderedGuardian.children[1], null)
})

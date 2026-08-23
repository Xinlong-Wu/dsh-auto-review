import { test } from 'vitest'
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG, createConfigController, resolveConfig, resolveReviewRoute } from '../src/config.js'

test('resolveConfig applies defaults and freezes the result', () => {
  const config = resolveConfig({})
  assert.deepEqual(config, DEFAULT_CONFIG)
  assert.equal(config.trajectoryEnabled, false)
  assert.equal(Object.isFrozen(config), true)
})

test('provider and model must be configured together', () => {
  assert.throws(() => resolveConfig({ provider: 'deepseek' }), /configured together/)
  assert.throws(() => resolveConfig({ model: 'chat' }), /configured together/)
  assert.deepEqual(resolveConfig({ provider: ' deepseek ', model: ' chat ' }).provider, 'deepseek')
})

test('numeric constraints and related budgets fail loud', () => {
  assert.throws(() => resolveConfig({ timeoutMs: 0 }), /timeoutMs/)
  assert.throws(() => resolveConfig({ maxActionBytes: 5000, maxEvidenceBytes: 4096 }), /cannot exceed/)
  assert.throws(() => resolveConfig({ maxAuditRecordBytes: 70000, auditMaxBytes: 65536 }), /cannot exceed/)
  assert.throws(() => resolveConfig({ manualOverride: 'always' }), /manualOverride/)
  assert.throws(() => resolveConfig({ auditDetail: 'raw' }), /auditDetail/)
  assert.throws(() => resolveConfig({ auditPath: '   ' }), /auditPath/)
  assert.throws(() => resolveConfig({ trajectoryEnabled: 'yes' }), /trajectoryEnabled/)
  assert.equal(resolveConfig({ trajectoryEnabled: true }).trajectoryEnabled, true)
})

test('config controller restores base and ignores stale owners', () => {
  const controller = createConfigController({ provider: 'base', model: 'm' })
  const first = controller.claim({ provider: 'one', model: 'm' })
  const second = controller.claim({ provider: 'two', model: 'm' })
  first.release()
  assert.equal(controller.get().provider, 'two')
  second.update({ provider: 'three', model: 'm' })
  assert.equal(controller.get().provider, 'three')
  second.release()
  assert.equal(controller.get().provider, 'base')
})

test('review route prefers configured route then session route', () => {
  const session = { requestHeader: () => ({ config: { provider: 'session', model: 'model' } }) }
  assert.deepEqual(resolveReviewRoute(resolveConfig({ provider: 'fixed', model: 'reviewer' }), session), { provider: 'fixed', model: 'reviewer' })
  assert.deepEqual(resolveReviewRoute(resolveConfig({}), session), { provider: 'session', model: 'model' })
  assert.throws(() => resolveReviewRoute(resolveConfig({}), { requestHeader: () => undefined }), /route is unavailable/)
})

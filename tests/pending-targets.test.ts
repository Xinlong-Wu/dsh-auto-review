import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createPendingTargetStore } from '../src/pending-targets.js'

test('pending targets are one-use and scoped to exact Session identity', () => {
  const store = createPendingTargetStore()
  const first = { id: 'same' }
  const second = { id: 'same' }
  const target = { kind: 'network-access' }
  const correlation = {}
  store.issue(first, 'call', target, correlation)
  assert.equal(store.consume(second, 'call', correlation), undefined)
  assert.equal(store.consume(first, 'other-call', correlation), undefined)
  assert.equal(store.consume(first, 'call', {}), undefined)
  assert.equal(store.consume(first, 'call', correlation), target)
  assert.equal(store.consume(first, 'call', correlation), undefined)
  assert.equal(store.size(), 0)
})

test('pending target store rejects ambiguous duplicate calls and clears state', () => {
  const store = createPendingTargetStore()
  const session = { id: 's' }
  const correlation = {}
  store.issue(session, 'call', { kind: 'shell-execution' }, correlation)
  assert.throws(() => store.issue(session, 'call', { kind: 'network-access' }, correlation), /duplicate pending target/)
  assert.equal(store.size(), 1)
  store.clear()
  assert.equal(store.size(), 0)
})

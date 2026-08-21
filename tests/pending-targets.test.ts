import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createPendingTargetStore } from '../src/pending-targets.js'

test('pending targets are one-use and scoped to exact Session identity', () => {
  const store = createPendingTargetStore()
  const first = { id: 'same' }
  const second = { id: 'same' }
  const target = { kind: 'network-access' }
  const token = store.issue(first, 'call', target)
  assert.equal(store.consume(second, 'call', token), undefined)
  assert.equal(store.consume(first, 'call', 'wrong'), undefined)
  assert.equal(store.consume(first, 'call', token), target)
  assert.equal(store.consume(first, 'call', token), undefined)
  assert.equal(store.size(), 0)
})

test('pending target store rejects ambiguous duplicate calls and clears state', () => {
  const store = createPendingTargetStore()
  const session = { id: 's' }
  store.issue(session, 'call', { kind: 'shell-execution' })
  assert.throws(() => store.issue(session, 'call', { kind: 'network-access' }), /duplicate pending target/)
  assert.equal(store.size(), 1)
  store.clear()
  assert.equal(store.size(), 0)
})

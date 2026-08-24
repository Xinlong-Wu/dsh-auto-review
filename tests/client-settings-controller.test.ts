import { test } from 'vitest'
import assert from 'node:assert/strict'
import { inheritedFieldValue, validateDraft, valuesToDraft } from '../src/client/settings-controller.js'

test('missing fields from an older Settings snapshot receive valid current defaults', () => {
  const draft = valuesToDraft({})
  assert.equal(Object.hasOwn(draft, 'trajectoryEnabled'), false)
  assert.equal(draft.reviewShell, 'true')
  assert.equal(draft.timeoutMs, '30000')
  assert.equal(validateDraft(draft), undefined)
})

test('resetting a field missing from the inherited snapshot uses its current default', () => {
  const snapshot = {
    status: 'ready', value: {}, base: {}, user: {}, revision: 1, writable: true, mode: 'host',
  }
  assert.equal(inheritedFieldValue(snapshot, 'reviewShell'), 'true')
})

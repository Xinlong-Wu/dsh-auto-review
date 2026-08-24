import { test } from 'vitest'
import assert from 'node:assert/strict'
import { guardianReasonSummary } from '../src/events.js'

test('Guardian reason summary is bounded and redacts common sensitive values', () => {
  assert.equal(guardianReasonSummary(null), null)
  assert.equal(guardianReasonSummary('   '), null)
  assert.equal(
    guardianReasonSummary('High risk because token=abc123 and https://example.com/run?key=value&mode=test expose credentials.'),
    'High risk because token=[redacted] and https://example.com/run?key=[redacted]&mode=[redacted] expose credentials.',
  )
  assert.equal(guardianReasonSummary('command contains secret ABC'), 'command contains secret [redacted]')
  assert.equal(guardianReasonSummary('x'.repeat(300))?.length, 240)
})

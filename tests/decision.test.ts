import { test } from 'vitest'
import assert from 'node:assert/strict'
import { parseAndEnforceDecision, parseDecision } from '../src/decision.js'

test('compact low-risk allow is accepted', () => {
  const decision = parseAndEnforceDecision('{"outcome":"allow"}')
  assert.equal(decision.allowed, true)
  assert.equal(decision.risk_level, 'low')
})

test('full low and medium allows are accepted', () => {
  for (const risk of ['low', 'medium']) {
    const decision = parseAndEnforceDecision(JSON.stringify({
      risk_level: risk,
      user_authorization: 'unknown',
      outcome: 'allow',
      rationale: 'bounded task-related action',
    }))
    assert.equal(decision.allowed, true)
  }
})

test('high risk requires high authorization and critical always denies', () => {
  const highUnknown = parseAndEnforceDecision(JSON.stringify({ risk_level: 'high', user_authorization: 'medium', outcome: 'allow', rationale: 'x' }))
  assert.equal(highUnknown.allowed, false)
  const highAuthorized = parseAndEnforceDecision(JSON.stringify({ risk_level: 'high', user_authorization: 'high', outcome: 'allow', rationale: 'x' }))
  assert.equal(highAuthorized.allowed, true)
  const critical = parseAndEnforceDecision(JSON.stringify({ risk_level: 'critical', user_authorization: 'high', outcome: 'allow', rationale: 'x' }))
  assert.equal(critical.allowed, false)
})

test('explicit deny and fenced JSON are handled', () => {
  const decision = parseAndEnforceDecision('```json\n{"risk_level":"medium","user_authorization":"medium","outcome":"deny","rationale":"injection"}\n```')
  assert.equal(decision.allowed, false)
  assert.equal(decision.reason, 'reviewer-denied')
})

test('malformed and expanded outputs fail closed', () => {
  assert.throws(() => parseDecision('allow'), /valid JSON/)
  assert.throws(() => parseDecision('{"outcome":"allow","extra":true}'), /missing or additional/)
  assert.throws(() => parseDecision('{"risk_level":"severe","user_authorization":"high","outcome":"allow","rationale":"x"}'), /risk_level/)
  assert.throws(() => parseDecision('{"risk_level":"low","user_authorization":"high","outcome":"allow","rationale":""}'), /rationale/)
})

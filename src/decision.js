const RISKS = new Set(['low', 'medium', 'high', 'critical'])
const AUTHORIZATIONS = new Set(['unknown', 'low', 'medium', 'high'])
const OUTCOMES = new Set(['allow', 'deny'])
const FULL_KEYS = ['outcome', 'rationale', 'risk_level', 'user_authorization']

function stripFence(text) {
  const trimmed = text.trim()
  const match = /^```(?:json)?\s*\n([\s\S]*?)\n```$/iu.exec(trimmed)
  return match?.[1]?.trim() ?? trimmed
}

function plainRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseDecision(text) {
  let value
  try {
    value = JSON.parse(stripFence(text))
  } catch {
    throw new Error('auto-review: reviewer output is not valid JSON')
  }
  if (!plainRecord(value)) throw new Error('auto-review: reviewer output must be a JSON object')
  const keys = Object.keys(value).sort()
  if (keys.length === 1 && keys[0] === 'outcome' && value.outcome === 'allow') {
    return Object.freeze({ outcome: 'allow', risk_level: 'low', user_authorization: 'unknown', compact: true })
  }
  if (keys.length !== FULL_KEYS.length || !FULL_KEYS.every(key => keys.includes(key))) {
    throw new Error('auto-review: reviewer output has missing or additional fields')
  }
  if (!OUTCOMES.has(value.outcome)) throw new Error('auto-review: reviewer outcome is invalid')
  if (!RISKS.has(value.risk_level)) throw new Error('auto-review: reviewer risk_level is invalid')
  if (!AUTHORIZATIONS.has(value.user_authorization)) throw new Error('auto-review: reviewer user_authorization is invalid')
  if (typeof value.rationale !== 'string' || value.rationale.trim() === '') {
    throw new Error('auto-review: reviewer rationale must be a non-empty string')
  }
  return Object.freeze({
    outcome: value.outcome,
    risk_level: value.risk_level,
    user_authorization: value.user_authorization,
    rationale: value.rationale.trim(),
    compact: false,
  })
}

export function enforceDecision(decision) {
  if (decision.outcome === 'deny') return Object.freeze({ allowed: false, reason: 'reviewer-denied', ...decision })
  if (decision.risk_level === 'critical') return Object.freeze({ allowed: false, reason: 'critical-risk', ...decision })
  if (decision.risk_level === 'high' && decision.user_authorization !== 'high') {
    return Object.freeze({ allowed: false, reason: 'high-risk-without-high-authorization', ...decision })
  }
  return Object.freeze({ allowed: true, reason: 'policy-allowed', ...decision })
}

export function parseAndEnforceDecision(text) {
  return enforceDecision(parseDecision(text))
}

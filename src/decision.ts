export type RiskLevel = 'low' | 'medium' | 'high' | 'critical'
export type AuthorizationLevel = 'unknown' | 'low' | 'medium' | 'high'
export type ReviewOutcome = 'allow' | 'deny'

export interface ReviewDecision {
  readonly outcome: ReviewOutcome
  readonly risk_level: RiskLevel
  readonly user_authorization: AuthorizationLevel
  readonly rationale?: string
  readonly compact: boolean
}

export type EnforcedDecision = Readonly<ReviewDecision & (
  | { allowed: true; reason: 'policy-allowed' }
  | { allowed: false; reason: 'reviewer-denied' | 'critical-risk' | 'high-risk-without-high-authorization' }
)>

const RISKS = new Set<RiskLevel>(['low', 'medium', 'high', 'critical'])
const AUTHORIZATIONS = new Set<AuthorizationLevel>(['unknown', 'low', 'medium', 'high'])
const OUTCOMES = new Set<ReviewOutcome>(['allow', 'deny'])
const FULL_KEYS = ['outcome', 'rationale', 'risk_level', 'user_authorization'] as const

function stripFence(text: string): string {
  const trimmed = text.trim()
  const match = /^```(?:json)?\s*\n([\s\S]*?)\n```$/iu.exec(trimmed)
  return match?.[1]?.trim() ?? trimmed
}

function plainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseDecision(text: string): ReviewDecision {
  let value: unknown
  try {
    value = JSON.parse(stripFence(text)) as unknown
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
  if (typeof value.outcome !== 'string' || !OUTCOMES.has(value.outcome as ReviewOutcome)) throw new Error('auto-review: reviewer outcome is invalid')
  if (typeof value.risk_level !== 'string' || !RISKS.has(value.risk_level as RiskLevel)) throw new Error('auto-review: reviewer risk_level is invalid')
  if (typeof value.user_authorization !== 'string' || !AUTHORIZATIONS.has(value.user_authorization as AuthorizationLevel)) {
    throw new Error('auto-review: reviewer user_authorization is invalid')
  }
  if (typeof value.rationale !== 'string' || value.rationale.trim() === '') {
    throw new Error('auto-review: reviewer rationale must be a non-empty string')
  }
  return Object.freeze({
    outcome: value.outcome as ReviewOutcome,
    risk_level: value.risk_level as RiskLevel,
    user_authorization: value.user_authorization as AuthorizationLevel,
    rationale: value.rationale.trim(),
    compact: false,
  })
}

export function enforceDecision(decision: ReviewDecision): EnforcedDecision {
  if (decision.outcome === 'deny') return Object.freeze({ allowed: false, reason: 'reviewer-denied', ...decision })
  if (decision.risk_level === 'critical') return Object.freeze({ allowed: false, reason: 'critical-risk', ...decision })
  if (decision.risk_level === 'high' && decision.user_authorization !== 'high') {
    return Object.freeze({ allowed: false, reason: 'high-risk-without-high-authorization', ...decision })
  }
  return Object.freeze({ allowed: true, reason: 'policy-allowed', ...decision })
}

export function parseAndEnforceDecision(text: string): EnforcedDecision {
  return enforceDecision(parseDecision(text))
}

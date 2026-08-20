import z from '@deepseek-ai/schemastery'

export const SETTINGS_NAMESPACE = 'auto-review'

export const DEFAULT_CONFIG = Object.freeze({
  timeoutMs: 30_000,
  maxOutputTokens: 600,
  maxEvidenceBytes: 128 * 1024,
  maxActionBytes: 32 * 1024,
  maxTranscriptEntries: 80,
  maxEntryBytes: 8 * 1024,
  reviewShell: true,
  reviewNetwork: true,
  reviewMcp: true,
  reviewGenericApproval: true,
  manualOverride: 'denied-and-unavailable',
  auditEnabled: true,
  auditDetail: 'summary',
  auditMaxBytes: 16 * 1024 * 1024,
  maxAuditRecordBytes: 256 * 1024,
})

const numericConfigSchema = {
  timeoutMs: z.number().step(1).min(1).max(120_000).default(DEFAULT_CONFIG.timeoutMs),
  maxOutputTokens: z.number().step(1).min(64).max(4_096).default(DEFAULT_CONFIG.maxOutputTokens),
  maxEvidenceBytes: z.number().step(1).min(4_096).max(1024 * 1024).default(DEFAULT_CONFIG.maxEvidenceBytes),
  maxActionBytes: z.number().step(1).min(1_024).max(256 * 1024).default(DEFAULT_CONFIG.maxActionBytes),
  maxTranscriptEntries: z.number().step(1).min(1).max(500).default(DEFAULT_CONFIG.maxTranscriptEntries),
  maxEntryBytes: z.number().step(1).min(256).max(64 * 1024).default(DEFAULT_CONFIG.maxEntryBytes),
  auditMaxBytes: z.number().step(1).min(64 * 1024).max(1024 * 1024 * 1024).default(DEFAULT_CONFIG.auditMaxBytes),
  maxAuditRecordBytes: z.number().step(1).min(8 * 1024).max(4 * 1024 * 1024).default(DEFAULT_CONFIG.maxAuditRecordBytes),
}

const policyConfigSchema = {
  reviewShell: z.boolean().default(DEFAULT_CONFIG.reviewShell),
  reviewNetwork: z.boolean().default(DEFAULT_CONFIG.reviewNetwork),
  reviewMcp: z.boolean().default(DEFAULT_CONFIG.reviewMcp),
  reviewGenericApproval: z.boolean().default(DEFAULT_CONFIG.reviewGenericApproval),
  manualOverride: z.union(['denied-and-unavailable', 'denied-only', 'never']).default(DEFAULT_CONFIG.manualOverride),
  auditEnabled: z.boolean().default(DEFAULT_CONFIG.auditEnabled),
  auditPath: z.string(),
  auditDetail: z.union(['summary', 'full']).default(DEFAULT_CONFIG.auditDetail),
}

export const Config = z.object({
  provider: z.string(),
  model: z.string(),
  ...numericConfigSchema,
  ...policyConfigSchema,
})

export const SettingsConfig = z.object({
  route: z.object({
    provider: z.string().required(),
    model: z.string().required(),
  }),
  ...numericConfigSchema,
  ...policyConfigSchema,
})

function optionalNonEmpty(value, field) {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`auto-review: ${field} must be a non-empty string when configured`)
  }
  return value.trim()
}

function integerInRange(value, field, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new TypeError(`auto-review: ${field} must be an integer from ${minimum} through ${maximum}`)
  }
  return value
}

function booleanValue(value, field, fallback) {
  const resolved = value ?? fallback
  if (typeof resolved !== 'boolean') throw new TypeError(`auto-review: ${field} must be a boolean`)
  return resolved
}

function enumValue(value, field, allowed, fallback) {
  const resolved = value ?? fallback
  if (!allowed.includes(resolved)) throw new TypeError(`auto-review: ${field} must be one of ${allowed.join(', ')}`)
  return resolved
}

export function resolveConfig(input = {}) {
  const provider = optionalNonEmpty(input.provider, 'provider')
  const model = optionalNonEmpty(input.model, 'model')
  const auditPath = optionalNonEmpty(input.auditPath, 'auditPath')
  if ((provider === undefined) !== (model === undefined)) {
    throw new TypeError('auto-review: provider and model must be configured together')
  }
  const resolved = {
    ...(provider === undefined ? {} : { provider, model }),
    ...(auditPath === undefined ? {} : { auditPath }),
    timeoutMs: integerInRange(input.timeoutMs ?? DEFAULT_CONFIG.timeoutMs, 'timeoutMs', 1, 120_000),
    maxOutputTokens: integerInRange(input.maxOutputTokens ?? DEFAULT_CONFIG.maxOutputTokens, 'maxOutputTokens', 64, 4_096),
    maxEvidenceBytes: integerInRange(input.maxEvidenceBytes ?? DEFAULT_CONFIG.maxEvidenceBytes, 'maxEvidenceBytes', 4_096, 1024 * 1024),
    maxActionBytes: integerInRange(input.maxActionBytes ?? DEFAULT_CONFIG.maxActionBytes, 'maxActionBytes', 1_024, 256 * 1024),
    maxTranscriptEntries: integerInRange(input.maxTranscriptEntries ?? DEFAULT_CONFIG.maxTranscriptEntries, 'maxTranscriptEntries', 1, 500),
    maxEntryBytes: integerInRange(input.maxEntryBytes ?? DEFAULT_CONFIG.maxEntryBytes, 'maxEntryBytes', 256, 64 * 1024),
    auditMaxBytes: integerInRange(input.auditMaxBytes ?? DEFAULT_CONFIG.auditMaxBytes, 'auditMaxBytes', 64 * 1024, 1024 * 1024 * 1024),
    maxAuditRecordBytes: integerInRange(input.maxAuditRecordBytes ?? DEFAULT_CONFIG.maxAuditRecordBytes, 'maxAuditRecordBytes', 8 * 1024, 4 * 1024 * 1024),
    reviewShell: booleanValue(input.reviewShell, 'reviewShell', DEFAULT_CONFIG.reviewShell),
    reviewNetwork: booleanValue(input.reviewNetwork, 'reviewNetwork', DEFAULT_CONFIG.reviewNetwork),
    reviewMcp: booleanValue(input.reviewMcp, 'reviewMcp', DEFAULT_CONFIG.reviewMcp),
    reviewGenericApproval: booleanValue(input.reviewGenericApproval, 'reviewGenericApproval', DEFAULT_CONFIG.reviewGenericApproval),
    manualOverride: enumValue(input.manualOverride, 'manualOverride', ['denied-and-unavailable', 'denied-only', 'never'], DEFAULT_CONFIG.manualOverride),
    auditEnabled: booleanValue(input.auditEnabled, 'auditEnabled', DEFAULT_CONFIG.auditEnabled),
    auditDetail: enumValue(input.auditDetail, 'auditDetail', ['summary', 'full'], DEFAULT_CONFIG.auditDetail),
  }
  if (resolved.maxActionBytes > resolved.maxEvidenceBytes) {
    throw new TypeError('auto-review: maxActionBytes cannot exceed maxEvidenceBytes')
  }
  if (resolved.maxAuditRecordBytes > resolved.auditMaxBytes) {
    throw new TypeError('auto-review: maxAuditRecordBytes cannot exceed auditMaxBytes')
  }
  return Object.freeze(resolved)
}

export function configToSettings(config) {
  return Object.freeze({
    ...(config.provider === undefined ? {} : {
      route: Object.freeze({ provider: config.provider, model: config.model }),
    }),
    ...(config.auditPath === undefined ? {} : { auditPath: config.auditPath }),
    timeoutMs: config.timeoutMs,
    maxOutputTokens: config.maxOutputTokens,
    maxEvidenceBytes: config.maxEvidenceBytes,
    maxActionBytes: config.maxActionBytes,
    maxTranscriptEntries: config.maxTranscriptEntries,
    maxEntryBytes: config.maxEntryBytes,
    reviewShell: config.reviewShell,
    reviewNetwork: config.reviewNetwork,
    reviewMcp: config.reviewMcp,
    reviewGenericApproval: config.reviewGenericApproval,
    manualOverride: config.manualOverride,
    auditEnabled: config.auditEnabled,
    auditDetail: config.auditDetail,
    auditMaxBytes: config.auditMaxBytes,
    maxAuditRecordBytes: config.maxAuditRecordBytes,
  })
}

export function settingsToConfig(settings) {
  return resolveConfig({
    ...(settings.route === undefined ? {} : {
      provider: settings.route.provider,
      model: settings.route.model,
    }),
    auditPath: settings.auditPath,
    timeoutMs: settings.timeoutMs,
    maxOutputTokens: settings.maxOutputTokens,
    maxEvidenceBytes: settings.maxEvidenceBytes,
    maxActionBytes: settings.maxActionBytes,
    maxTranscriptEntries: settings.maxTranscriptEntries,
    maxEntryBytes: settings.maxEntryBytes,
    reviewShell: settings.reviewShell,
    reviewNetwork: settings.reviewNetwork,
    reviewMcp: settings.reviewMcp,
    reviewGenericApproval: settings.reviewGenericApproval,
    manualOverride: settings.manualOverride,
    auditEnabled: settings.auditEnabled,
    auditDetail: settings.auditDetail,
    auditMaxBytes: settings.auditMaxBytes,
    maxAuditRecordBytes: settings.maxAuditRecordBytes,
  })
}

export function validateResolvedSettings(value) {
  settingsToConfig(value)
}

export function createConfigController(baseInput = {}) {
  const base = resolveConfig(baseInput)
  let current = base
  let owner = 0
  return {
    get: () => current,
    base: () => base,
    claim(value) {
      const token = ++owner
      current = resolveConfig(value)
      return {
        update(next) {
          if (owner === token) current = resolveConfig(next)
        },
        release() {
          if (owner === token) {
            owner += 1
            current = base
          }
        },
      }
    },
  }
}

export function resolveReviewRoute(config, session) {
  if (config.provider !== undefined && config.model !== undefined) {
    return { provider: config.provider, model: config.model }
  }
  const routed = session.requestHeader?.()?.config
  if (routed === undefined || typeof routed.provider !== 'string' || routed.provider.length === 0
    || typeof routed.model !== 'string' || routed.model.length === 0) {
    throw new Error('auto-review: no reviewer provider/model is configured and the current session route is unavailable')
  }
  return { provider: routed.provider, model: routed.model }
}

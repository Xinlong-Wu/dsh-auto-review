import type { SettingsScopeSnapshot } from '@deepseek-ai/dsh-client-runtime/client'

export type FieldKind = 'text' | 'number' | 'boolean' | 'select'
export type FieldKey = 'provider' | 'model' | 'timeoutMs' | 'maxOutputTokens' | 'maxEvidenceBytes' | 'maxActionBytes'
  | 'maxTranscriptEntries' | 'maxEntryBytes' | 'reviewShell' | 'reviewNetwork' | 'reviewMcp'
  | 'reviewGenericApproval' | 'trajectoryEnabled' | 'manualOverride' | 'auditEnabled' | 'auditPath' | 'auditDetail'
  | 'auditMaxBytes' | 'maxAuditRecordBytes'

export type VisibleFieldKey = Exclude<FieldKey, 'trajectoryEnabled'>

export interface Field {
  readonly key: VisibleFieldKey
  readonly label: string
  readonly type: FieldKind
  readonly hint?: string
  readonly min?: number
  readonly max?: number
  readonly options?: readonly (readonly [string, string])[]
}

export type Draft = Record<VisibleFieldKey, string>
export type StorageKey = Exclude<VisibleFieldKey, 'provider' | 'model'> | 'route'
export type FieldGroupId = 'model' | 'scope' | 'evidence' | 'approval' | 'audit'
export interface FieldGroup { readonly id: FieldGroupId; readonly label: string; readonly fields: readonly VisibleFieldKey[]; readonly storage: readonly StorageKey[] }
export interface SettingsValue { readonly route?: { readonly provider: string; readonly model: string }; readonly [key: string]: unknown }
export interface SettingsSnapshot extends Omit<SettingsScopeSnapshot<SettingsValue>, 'base' | 'user'> { readonly base?: SettingsValue; readonly user?: Record<string, unknown> }
export type SettingOperation = { readonly field: string; readonly kind: 'unset' } | { readonly field: string; readonly kind: 'set'; readonly value: unknown }

export const FIELDS = [
  { key: 'provider', label: 'Provider', type: 'text', hint: '留空时复用当前会话的模型路由；必须与 Model 同时设置。' },
  { key: 'model', label: 'Model', type: 'text', hint: '留空时复用当前会话的模型路由；必须与 Provider 同时设置。' },
  { key: 'timeoutMs', label: '超时（毫秒）', type: 'number', min: 1, max: 120000 },
  { key: 'maxOutputTokens', label: '最大输出 Tokens', type: 'number', min: 64, max: 4096 },
  { key: 'maxEvidenceBytes', label: '最大证据字节数', type: 'number', min: 4096, max: 1048576 },
  { key: 'maxActionBytes', label: '最大动作参数字节数', type: 'number', min: 1024, max: 262144 },
  { key: 'maxTranscriptEntries', label: '最大上下文条目数', type: 'number', min: 1, max: 500 },
  { key: 'maxEntryBytes', label: '单条上下文字节数', type: 'number', min: 256, max: 65536 },
  { key: 'reviewShell', label: '非明确只读 Shell', type: 'boolean' },
  { key: 'reviewNetwork', label: 'Web/网络工具', type: 'boolean' },
  { key: 'reviewMcp', label: 'MCP 工具', type: 'boolean' },
  { key: 'reviewGenericApproval', label: '通用扩展权限', type: 'boolean' },
  // TODO(dsh-session-events): Restore this Trajectory toggle with the legacy projection after DSH
  // supports ignorable third-party Session events end-to-end.
  // { key: 'trajectoryEnabled', label: '在 Trajectory 中显示 Guardian Review', type: 'boolean' },
  { key: 'manualOverride', label: '人工覆盖策略', type: 'select', options: [
    ['denied-and-unavailable', '拒绝或 Reviewer 不可用时允许单次审批'],
    ['denied-only', '仅 Guardian 拒绝时允许单次审批'],
    ['never', '永不允许人工覆盖'],
  ] },
  { key: 'auditEnabled', label: '启用 JSONL 审计', type: 'boolean' },
  { key: 'auditPath', label: '审计文件路径', type: 'text', hint: '留空时使用 $DSH_HOME/audit/auto-review.jsonl。' },
  { key: 'auditDetail', label: '审计详情级别', type: 'select', options: [
    ['summary', '摘要和参数哈希'],
    ['full', '完整 Target（可能包含敏感参数）'],
  ] },
  { key: 'auditMaxBytes', label: '审计文件轮转字节数', type: 'number', min: 65536, max: 1073741824 },
  { key: 'maxAuditRecordBytes', label: '单条审计记录最大字节数', type: 'number', min: 8192, max: 4194304 },
] satisfies readonly Field[]

export function fieldFor(key: VisibleFieldKey): Field {
  const field = FIELDS.find(item => item.key === key)
  if (field === undefined) throw new Error(`unknown Auto Review settings field: ${key}`)
  return field
}

export const FIELD_GROUPS = [
  { id: 'model', label: '审查模型', fields: ['provider', 'model', 'timeoutMs', 'maxOutputTokens'], storage: ['route', 'timeoutMs', 'maxOutputTokens'] },
  { id: 'scope', label: '审查范围', fields: ['reviewShell', 'reviewNetwork', 'reviewMcp', 'reviewGenericApproval'], storage: ['reviewShell', 'reviewNetwork', 'reviewMcp', 'reviewGenericApproval'] },
  { id: 'evidence', label: '证据预算', fields: ['maxEvidenceBytes', 'maxActionBytes', 'maxTranscriptEntries', 'maxEntryBytes'], storage: ['maxEvidenceBytes', 'maxActionBytes', 'maxTranscriptEntries', 'maxEntryBytes'] },
  { id: 'approval', label: '人工审批', fields: ['manualOverride'], storage: ['manualOverride'] },
  // TODO(dsh-session-events): Restore the Trajectory settings group with the legacy projection.
  // { id: 'trajectory', label: 'Trajectory', fields: ['trajectoryEnabled'], storage: ['trajectoryEnabled'] },
  { id: 'audit', label: '审计', fields: ['auditEnabled', 'auditPath', 'auditDetail', 'auditMaxBytes', 'maxAuditRecordBytes'], storage: ['auditEnabled', 'auditPath', 'auditDetail', 'auditMaxBytes', 'maxAuditRecordBytes'] },
] satisfies readonly FieldGroup[]

const DEFAULT_DRAFT_VALUES: Readonly<Draft> = Object.freeze({
  provider: '',
  model: '',
  timeoutMs: '30000',
  maxOutputTokens: '600',
  maxEvidenceBytes: '131072',
  maxActionBytes: '32768',
  maxTranscriptEntries: '80',
  maxEntryBytes: '8192',
  reviewShell: 'true',
  reviewNetwork: 'true',
  reviewMcp: 'true',
  reviewGenericApproval: 'true',
  // TODO(dsh-session-events): Restore `trajectoryEnabled: 'false'` when the UI toggle returns.
  manualOverride: 'denied-and-unavailable',
  auditEnabled: 'true',
  auditPath: '',
  auditDetail: 'summary',
  auditMaxBytes: '16777216',
  maxAuditRecordBytes: '262144',
})

export function narrowSnapshot(snapshot: SettingsScopeSnapshot<SettingsValue>): SettingsSnapshot {
  return {
    ...snapshot,
    base: snapshot.base as SettingsValue | undefined,
    user: snapshot.user as Record<string, unknown> | undefined,
  }
}

export function valuesToDraft(value: SettingsValue | undefined): Draft {
  const draft = {} as Draft
  for (const field of FIELDS) {
    const current = field.key === 'provider' || field.key === 'model'
      ? value?.route?.[field.key]
      : value?.[field.key]
    draft[field.key] = current === undefined ? DEFAULT_DRAFT_VALUES[field.key] : String(current)
  }
  return draft
}

export function storageKeyFor(field: VisibleFieldKey): StorageKey {
  return field === 'provider' || field === 'model' ? 'route' : field
}

export function inheritedFieldValue(snapshot: SettingsSnapshot, field: VisibleFieldKey): string {
  const value = field === 'provider' || field === 'model'
    ? snapshot.base?.route?.[field]
    : snapshot.base?.[field]
  return value === undefined ? DEFAULT_DRAFT_VALUES[field] : String(value)
}

export function hasOwn(value: unknown, field: string): boolean {
  return typeof value === 'object' && value !== null && Object.prototype.hasOwnProperty.call(value, field)
}

export function validateDraft(draft: Draft): string | undefined {
  const provider = draft.provider.trim()
  const model = draft.model.trim()
  if ((provider === '') !== (model === '')) return 'Provider 和 Model 必须同时设置或同时留空。'
  const parsed: Record<VisibleFieldKey, string | number | boolean> = {} as Record<VisibleFieldKey, string | number | boolean>
  for (const field of FIELDS) {
    const raw = draft[field.key]
    if (field.type === 'text' || field.type === 'select') {
      parsed[field.key] = raw.trim()
      continue
    }
    if (field.type === 'boolean') {
      if (raw !== 'true' && raw !== 'false') return `${field.label} 的值无效。`
      parsed[field.key] = raw === 'true'
      continue
    }
    const number = Number(raw)
    if (!Number.isSafeInteger(number) || number < field.min || number > field.max) {
      return `${field.label} 必须是 ${field.min} 到 ${field.max} 之间的整数。`
    }
    parsed[field.key] = number
  }
  if (Number(parsed.maxActionBytes) > Number(parsed.maxEvidenceBytes)) return '最大动作参数字节数不能超过最大证据字节数。'
  if (Number(parsed.maxAuditRecordBytes) > Number(parsed.auditMaxBytes)) return '单条审计记录不能大于审计文件轮转上限。'
  if (!['denied-and-unavailable', 'denied-only', 'never'].includes(String(parsed.manualOverride))) return '人工覆盖策略无效。'
  if (!['summary', 'full'].includes(String(parsed.auditDetail))) return '审计详情级别无效。'
  return undefined
}

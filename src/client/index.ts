import React from 'react'
import type { ClientContext, SettingsScopeSnapshot } from '@deepseek-ai/dsh-client-runtime/client'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-plugins/client'
import { installAutoReviewPresentation } from './review.js'

type FieldKind = 'text' | 'number' | 'boolean' | 'select'
type FieldKey = 'provider' | 'model' | 'timeoutMs' | 'maxOutputTokens' | 'maxEvidenceBytes' | 'maxActionBytes'
  | 'maxTranscriptEntries' | 'maxEntryBytes' | 'reviewShell' | 'reviewNetwork' | 'reviewMcp'
  | 'reviewGenericApproval' | 'manualOverride' | 'auditEnabled' | 'auditPath' | 'auditDetail'
  | 'auditMaxBytes' | 'maxAuditRecordBytes'
interface Field { readonly key: FieldKey; readonly label: string; readonly type: FieldKind; readonly hint?: string; readonly min?: number; readonly max?: number; readonly options?: readonly (readonly [string, string])[] }
type Draft = Record<FieldKey, string>
type StorageKey = Exclude<FieldKey, 'provider' | 'model'> | 'route'
type FieldGroupId = 'model' | 'scope' | 'evidence' | 'approval' | 'audit'
interface FieldGroup { readonly id: FieldGroupId; readonly label: string; readonly fields: readonly FieldKey[]; readonly storage: readonly StorageKey[] }
interface SettingsValue { readonly route?: { readonly provider: string; readonly model: string }; readonly [key: string]: unknown }
interface SettingsSnapshot extends Omit<SettingsScopeSnapshot<SettingsValue>, 'base' | 'user'> { readonly base?: SettingsValue; readonly user?: Record<string, unknown> }
type SettingOperation = { readonly field: string; readonly kind: 'unset' } | { readonly field: string; readonly kind: 'set'; readonly value: unknown }
interface CardProps { useAutoReviewSettings: SnapshotSelectorHook<SettingsScopeSnapshot<SettingsValue>>; save(draft: Draft, resets: string[], touched: string[]): Promise<void> }

const FIELDS = [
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

function fieldFor(key: FieldKey): Field {
  const field = FIELDS.find(item => item.key === key)
  if (field === undefined) throw new Error(`unknown Auto Review settings field: ${key}`)
  return field
}

const FIELD_GROUPS = [
  { id: 'model', label: '审查模型', fields: ['provider', 'model', 'timeoutMs', 'maxOutputTokens'], storage: ['route', 'timeoutMs', 'maxOutputTokens'] },
  { id: 'scope', label: '审查范围', fields: ['reviewShell', 'reviewNetwork', 'reviewMcp', 'reviewGenericApproval'], storage: ['reviewShell', 'reviewNetwork', 'reviewMcp', 'reviewGenericApproval'] },
  { id: 'evidence', label: '证据预算', fields: ['maxEvidenceBytes', 'maxActionBytes', 'maxTranscriptEntries', 'maxEntryBytes'], storage: ['maxEvidenceBytes', 'maxActionBytes', 'maxTranscriptEntries', 'maxEntryBytes'] },
  { id: 'approval', label: '人工审批', fields: ['manualOverride'], storage: ['manualOverride'] },
  { id: 'audit', label: '审计', fields: ['auditEnabled', 'auditPath', 'auditDetail', 'auditMaxBytes', 'maxAuditRecordBytes'], storage: ['auditEnabled', 'auditPath', 'auditDetail', 'auditMaxBytes', 'maxAuditRecordBytes'] },
] satisfies readonly FieldGroup[]

const cardStyle: React.CSSProperties = {
  border: '1px solid var(--dsw-alias-border-l2)',
  background: 'var(--dsw-alias-bg-layer-2)',
  borderRadius: '12px',
  padding: '16px',
  display: 'flex',
  flexDirection: 'column',
  gap: '14px',
}
const fieldStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: '6px' }
const inputStyle: React.CSSProperties = {
  border: '1px solid var(--dsw-alias-border-l2)',
  background: 'var(--dsw-alias-bg-layer-3)',
  color: 'var(--dsw-alias-label-primary)',
  borderRadius: '8px',
  padding: '8px 10px',
  font: 'inherit',
}
function narrowSnapshot(snapshot: SettingsScopeSnapshot<SettingsValue>): SettingsSnapshot {
  return {
    ...snapshot,
    base: snapshot.base as SettingsValue | undefined,
    user: snapshot.user as Record<string, unknown> | undefined,
  }
}

function valuesToDraft(value: SettingsValue | undefined): Draft {
  const draft = {} as Draft
  for (const field of FIELDS) {
    const current = field.key === 'provider' || field.key === 'model'
      ? value?.route?.[field.key]
      : value?.[field.key]
    draft[field.key] = current === undefined ? '' : String(current)
  }
  return draft
}

function storageKeyFor(field: FieldKey): StorageKey {
  return field === 'provider' || field === 'model' ? 'route' : field
}

function inheritedFieldValue(snapshot: SettingsSnapshot, field: FieldKey): string {
  const value = field === 'provider' || field === 'model'
    ? snapshot.base?.route?.[field]
    : snapshot.base?.[field]
  return value === undefined ? '' : String(value)
}

function hasOwn(value: unknown, field: string): boolean {
  return typeof value === 'object' && value !== null && Object.prototype.hasOwnProperty.call(value, field)
}

function validateDraft(draft: Draft): string | undefined {
  const provider = draft.provider.trim()
  const model = draft.model.trim()
  if ((provider === '') !== (model === '')) return 'Provider 和 Model 必须同时设置或同时留空。'
  const parsed: Record<FieldKey, string | number | boolean> = {} as Record<FieldKey, string | number | boolean>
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

function AutoReviewSettingsCard(props: CardProps): React.ReactElement {
  const snapshot = narrowSnapshot(props.useAutoReviewSettings(value => value))
  const [draft, setDraft] = React.useState(() => valuesToDraft(snapshot.value))
  const [resets, setResets] = React.useState(() => new Set<string>())
  const [touched, setTouched] = React.useState(() => new Set<string>())
  const [dirty, setDirty] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState('')
  const [open, setOpen] = React.useState(false)

  React.useEffect(() => {
    if (!dirty && snapshot.status === 'ready') setDraft(valuesToDraft(snapshot.value))
  }, [snapshot, dirty])

  const edit = (key: FieldKey, value: string): void => {
    setDraft(current => ({ ...current, [key]: value }))
    const field = storageKeyFor(key)
    setResets(current => {
      const next = new Set(current)
      next.delete(field)
      return next
    })
    setTouched(current => new Set(current).add(field))
    setDirty(true)
    setError('')
  }
  const resetGroup = (group: FieldGroup): void => {
    setDraft(current => {
      const next = { ...current }
      for (const field of group.fields) next[field] = inheritedFieldValue(snapshot, field)
      return next
    })
    setResets(current => {
      const next = new Set(current)
      for (const field of group.storage) next.add(field)
      return next
    })
    setTouched(current => {
      const next = new Set(current)
      for (const field of group.storage) next.add(field)
      return next
    })
    setDirty(true)
    setError('')
  }
  const canResetGroup = (group: FieldGroup): boolean => group.storage.some(field => (
    !resets.has(field) && (touched.has(field) || hasOwn(snapshot.user, field))
  ))
  const discard = () => {
    setDraft(valuesToDraft(snapshot.value))
    setResets(new Set())
    setTouched(new Set())
    setDirty(false)
    setError('')
  }
  const save = async () => {
    const invalid = validateDraft(draft)
    if (invalid !== undefined) {
      setError(invalid)
      return
    }
    setSaving(true)
    setError('')
    try {
      await props.save(draft, [...resets], [...touched])
      setResets(new Set())
      setTouched(new Set())
      setDirty(false)
    } catch {
      setError('保存失败；Host 拒绝了设置或连接已发生变化。')
    } finally {
      setSaving(false)
    }
  }

  if (snapshot.status !== 'ready') {
    return React.createElement('section', { style: cardStyle, 'data-plugin': 'dsh-auto-review' },
      React.createElement('h3', null, 'Auto Review'),
      React.createElement('p', null, snapshot.status === 'loading' ? '正在读取配置…' : '当前环境未提供 Auto Review Settings。'))
  }

  const disabled = !snapshot.writable || saving
  const renderField = (field: Field) => field.type === 'boolean'
    ? React.createElement('label', { key: field.key, className: 'auto-review-settings-toggle' },
        React.createElement('span', { className: 'auto-review-settings-toggle-copy' },
          React.createElement('span', { className: 'auto-review-settings-label' }, field.label),
          field.hint === undefined ? null : React.createElement('small', null, field.hint)),
        React.createElement('span', { className: 'auto-review-switch' },
          React.createElement('input', {
            checked: draft[field.key] === 'true', type: 'checkbox', disabled,
            onChange: (event: React.ChangeEvent<HTMLInputElement>) => edit(field.key, event.target.checked ? 'true' : 'false'),
          }),
          React.createElement('span', { className: 'auto-review-switch-track', 'aria-hidden': true },
            React.createElement('span', { className: 'auto-review-switch-thumb' }))))
    : React.createElement('label', { key: field.key, className: 'auto-review-settings-field', style: fieldStyle },
        React.createElement('span', { className: 'auto-review-settings-label' }, field.label),
        field.type === 'select'
          ? React.createElement('select', {
              value: draft[field.key], disabled,
              onChange: (event: React.ChangeEvent<HTMLSelectElement>) => edit(field.key, event.target.value),
            }, ...(field.options ?? []).map(option => React.createElement('option', { key: option[0], value: option[0] }, option[1])))
          : React.createElement('input', {
              value: draft[field.key], type: field.type, min: field.min, max: field.max,
              disabled, style: inputStyle,
              onChange: (event: React.ChangeEvent<HTMLInputElement>) => edit(field.key, event.target.value),
            }),
        field.hint === undefined ? null : React.createElement('small', null, field.hint))

  return React.createElement('section', { className: 'auto-review-settings', 'data-plugin': 'dsh-auto-review' },
    React.createElement('button', {
      type: 'button', className: 'auto-review-disclosure', 'aria-expanded': open,
      'aria-label': `${open ? '折叠' : '展开'} Auto Review 设置`, onClick: () => setOpen(value => !value),
    },
    React.createElement('span', { className: 'auto-review-settings-head-text' },
      React.createElement('span', { className: 'auto-review-disclosure-title' }, 'Auto Review'),
      React.createElement('span', { className: 'auto-review-disclosure-summary' }, 'Guardian、人工单次审批和审计设置')),
    dirty ? React.createElement('span', { className: 'auto-review-badge' }, '未保存') : null,
    React.createElement('span', { className: 'auto-review-chevron', 'data-open': open, 'aria-hidden': true }, '⌄')),
    open
      ? React.createElement('div', { className: 'auto-review-body' },
          React.createElement('div', { className: 'auto-review-settings-groups' },
            ...FIELD_GROUPS.map(group => React.createElement('section', { key: group.id, className: 'auto-review-settings-group' },
              React.createElement('div', { className: 'auto-review-settings-group-head' },
                React.createElement('h4', null, group.label),
                canResetGroup(group)
                  ? React.createElement('button', { type: 'button', disabled, className: 'auto-review-reset', onClick: () => resetGroup(group) }, '重置为组合配置')
                  : null),
              React.createElement('div', { className: 'auto-review-settings-group-fields' },
                ...group.fields.map(fieldFor).map(renderField))))),
          error === '' ? null : React.createElement('p', { role: 'alert', className: 'auto-review-error' }, error),
          React.createElement('div', { className: 'auto-review-actions' },
            React.createElement('button', { type: 'button', disabled: disabled || !dirty, onClick: save }, saving ? '保存中…' : '保存'),
            React.createElement('button', { type: 'button', disabled: disabled || !dirty, onClick: discard }, '放弃')),
          snapshot.writable ? null : React.createElement('p', null, '当前 Settings provider 为只读。'))
      : null)
}

const inject = ['slots', 'conversationEvents']

function apply(ctx: ClientContext): void {
  installAutoReviewPresentation(ctx)
  ctx.inject(['settingsScope'], (scope) => {
    const settings = scope.settingsScope.bind<SettingsValue>({ namespace: 'auto-review' })
    const slots = scope.get('slots')
    if (slots === undefined) return
    slots.inject('settings.plugin.item', () => slots.register({
      name: 'settings.plugin.item',
      key: 'auto-review',
      inject: () => ({
        hooks: { autoReviewSettings: settings },
        save: async (draft: Draft, resets: string[], touchedFields: string[] = Object.keys(draft)) => {
          const before = narrowSnapshot(settings.getSnapshot())
          if (before.status !== 'ready' || !before.writable) throw new Error('settings unavailable')
          const originalUser = JSON.parse(JSON.stringify(before.user ?? {})) as Record<string, unknown>
          const resetSet = new Set(resets)
          const touchedSet = new Set(touchedFields.map(field => field === 'provider' || field === 'model' ? 'route' : field))
          const operations: SettingOperation[] = []
          const desiredRoute = draft.provider.trim() === ''
            ? undefined
            : { provider: draft.provider.trim(), model: draft.model.trim() }
          const currentRoute = before.value?.route
          const routeChanged = JSON.stringify(desiredRoute) !== JSON.stringify(currentRoute)
          const routeOverridden = hasOwn(before.user, 'route')
          if (touchedSet.has('route')) {
            if (resetSet.has('route')) {
              if (routeOverridden) operations.push({ field: 'route', kind: 'unset' })
            } else if (desiredRoute === undefined) {
              if (routeOverridden) operations.push({ field: 'route', kind: 'unset' })
            } else if (routeChanged) {
              operations.push({ field: 'route', kind: 'set', value: desiredRoute })
            }
          }

          const numericOperations: SettingOperation[] = []
          for (const field of FIELDS.filter(item => item.type === 'number')) {
            if (!touchedSet.has(field.key)) continue
            const desired = Number(draft[field.key])
            const current = before.value?.[field.key]
            const overridden = Object.prototype.hasOwnProperty.call(before.user ?? {}, field.key)
            if (resetSet.has(field.key)) {
              if (overridden) numericOperations.push({ field: field.key, kind: 'unset' })
            } else if (desired !== current) {
              numericOperations.push({ field: field.key, kind: 'set', value: desired })
            }
          }
          const actionIndex = numericOperations.findIndex(item => item.field === 'maxActionBytes')
          const evidenceIndex = numericOperations.findIndex(item => item.field === 'maxEvidenceBytes')
          if (actionIndex >= 0 && evidenceIndex >= 0) {
            const action = numericOperations[actionIndex]
            const evidence = numericOperations[evidenceIndex]
            numericOperations.splice(Math.max(actionIndex, evidenceIndex), 1)
            numericOperations.splice(Math.min(actionIndex, evidenceIndex), 1)
            const desiredEvidence = Number(draft.maxEvidenceBytes)
            const currentAction = Number(before.value?.maxActionBytes)
            if (desiredEvidence < currentAction) numericOperations.unshift(action, evidence)
            else numericOperations.unshift(evidence, action)
          }
          const auditRecordIndex = numericOperations.findIndex(item => item.field === 'maxAuditRecordBytes')
          const auditMaxIndex = numericOperations.findIndex(item => item.field === 'auditMaxBytes')
          if (auditRecordIndex >= 0 && auditMaxIndex >= 0) {
            const recordLimit = numericOperations[auditRecordIndex]
            const auditLimit = numericOperations[auditMaxIndex]
            numericOperations.splice(Math.max(auditRecordIndex, auditMaxIndex), 1)
            numericOperations.splice(Math.min(auditRecordIndex, auditMaxIndex), 1)
            const desiredAuditMax = Number(draft.auditMaxBytes)
            const currentRecordLimit = Number(before.value?.maxAuditRecordBytes)
            if (desiredAuditMax < currentRecordLimit) numericOperations.push(recordLimit, auditLimit)
            else numericOperations.push(auditLimit, recordLimit)
          }
          operations.push(...numericOperations)

          for (const field of FIELDS.filter(item => item.type !== 'number' && item.key !== 'provider' && item.key !== 'model')) {
            if (!touchedSet.has(field.key)) continue
            const overridden = Object.prototype.hasOwnProperty.call(before.user ?? {}, field.key)
            if (resetSet.has(field.key)) {
              if (overridden) operations.push({ field: field.key, kind: 'unset' })
              continue
            }
            const desired = field.type === 'boolean' ? draft[field.key] === 'true' : draft[field.key].trim()
            if (field.key === 'auditPath' && desired === '') {
              if (overridden) operations.push({ field: field.key, kind: 'unset' })
            } else if (desired !== before.value?.[field.key]) {
              operations.push({ field: field.key, kind: 'set', value: desired })
            }
          }

          const verifyOperations = (snapshot: SettingsSnapshot, expected: readonly SettingOperation[]): void => {
            if (snapshot.status !== 'ready') throw new Error('settings unavailable after write')
            for (const operation of expected) {
              const isOverride = Object.prototype.hasOwnProperty.call(snapshot.user ?? {}, operation.field)
              if (operation.kind === 'unset') {
                if (isOverride) throw new Error(`settings reset did not land: ${operation.field}`)
              } else if (!isOverride || JSON.stringify(snapshot.value?.[operation.field]) !== JSON.stringify(operation.value)) {
                throw new Error(`settings write did not land: ${operation.field}`)
              }
            }
          }
          const rollback = async () => {
            const restore: SettingOperation[] = [...new Set(operations.map(operation => operation.field))].reverse().map<SettingOperation>(field => (
              Object.prototype.hasOwnProperty.call(originalUser, field)
                ? { field, kind: 'set', value: originalUser[field] }
                : { field, kind: 'unset' }
            ))
            for (const operation of restore) {
              if (operation.kind === 'unset') await settings.unset(operation.field)
              else await settings.set(operation.field, operation.value)
            }
            verifyOperations(narrowSnapshot(settings.getSnapshot()), restore)
          }
          try {
            for (const operation of operations) {
              if (operation.kind === 'unset') await settings.unset(operation.field)
              else await settings.set(operation.field, operation.value)
            }
            verifyOperations(narrowSnapshot(settings.getSnapshot()), operations)
          } catch (error) {
            try {
              await rollback()
            } catch (rollbackError) {
              throw new AggregateError([error, rollbackError], 'settings save and rollback both failed')
            }
            throw error
          }
        },
      }),
    }, AutoReviewSettingsCard))
  })
}

export { inject, apply }

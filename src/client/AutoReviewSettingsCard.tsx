import { useEffect, useState, type ChangeEvent, type ReactElement } from 'react'
import type { SettingsScopeSnapshot } from '@deepseek-ai/dsh-client-runtime/client'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import {
  FIELD_GROUPS,
  fieldFor,
  hasOwn,
  inheritedFieldValue,
  narrowSnapshot,
  storageKeyFor,
  validateDraft,
  valuesToDraft,
  type Draft,
  type Field,
  type FieldGroup,
  type SettingsValue,
} from './settings-controller.js'

export interface AutoReviewSettingsCardProps {
  useAutoReviewSettings: SnapshotSelectorHook<SettingsScopeSnapshot<SettingsValue>>
  save(draft: Draft, resets: string[], touched: string[]): Promise<void>
}

export function AutoReviewSettingsCard(props: AutoReviewSettingsCardProps): ReactElement {
  const snapshot = narrowSnapshot(props.useAutoReviewSettings(value => value))
  const [draft, setDraft] = useState(() => valuesToDraft(snapshot.value))
  const [resets, setResets] = useState(() => new Set<string>())
  const [touched, setTouched] = useState(() => new Set<string>())
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!dirty && snapshot.status === 'ready') setDraft(valuesToDraft(snapshot.value))
  }, [snapshot, dirty])

  const edit = (key: Field['key'], value: string): void => {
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

  const discard = (): void => {
    setDraft(valuesToDraft(snapshot.value))
    setResets(new Set())
    setTouched(new Set())
    setDirty(false)
    setError('')
  }

  const save = async (): Promise<void> => {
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
    return (
      <section className="auto-review-settings" data-plugin="dsh-auto-review">
        <h3>Auto Review</h3>
        <p>{snapshot.status === 'loading' ? '正在读取配置…' : '当前环境未提供 Auto Review Settings。'}</p>
      </section>
    )
  }

  const disabled = !snapshot.writable || saving
  const renderField = (field: Field) => field.type === 'boolean'
    ? (
      <label key={field.key} className="auto-review-settings-toggle">
        <span className="auto-review-settings-toggle-copy">
          <span className="auto-review-settings-label">{field.label}</span>
          {field.hint === undefined ? null : <small>{field.hint}</small>}
        </span>
        <span className="auto-review-switch">
          <input
            checked={draft[field.key] === 'true'}
            type="checkbox"
            disabled={disabled}
            onChange={(event: ChangeEvent<HTMLInputElement>) => edit(field.key, event.target.checked ? 'true' : 'false')}
          />
          <span className="auto-review-switch-track" aria-hidden="true">
            <span className="auto-review-switch-thumb" />
          </span>
        </span>
      </label>
      )
    : (
      <label key={field.key} className="auto-review-settings-field">
        <span className="auto-review-settings-label">{field.label}</span>
        {field.type === 'select'
          ? (
            <select
              value={draft[field.key]}
              disabled={disabled}
              onChange={(event: ChangeEvent<HTMLSelectElement>) => edit(field.key, event.target.value)}
            >
              {(field.options ?? []).map(option => <option key={option[0]} value={option[0]}>{option[1]}</option>)}
            </select>
            )
          : (
            <input
              value={draft[field.key]}
              type={field.type}
              min={field.min}
              max={field.max}
              disabled={disabled}
              onChange={(event: ChangeEvent<HTMLInputElement>) => edit(field.key, event.target.value)}
            />
            )}
        {field.hint === undefined ? null : <small>{field.hint}</small>}
      </label>
      )

  return (
    <section className="auto-review-settings" data-plugin="dsh-auto-review">
      <button
        type="button"
        className="auto-review-disclosure"
        aria-expanded={open}
        aria-label={`${open ? '折叠' : '展开'} Auto Review 设置`}
        onClick={() => { setOpen(value => !value) }}
      >
        <span className="auto-review-settings-head-text">
          <span className="auto-review-disclosure-title">Auto Review</span>
          <span className="auto-review-disclosure-summary">Guardian、人工单次审批和审计设置</span>
        </span>
        {dirty ? <span className="auto-review-badge">未保存</span> : null}
        <span className="auto-review-chevron" data-open={open} aria-hidden="true">⌄</span>
      </button>
      {open
        ? (
          <div className="auto-review-body">
            <div className="auto-review-settings-groups">
              {FIELD_GROUPS.map(group => (
                <section key={group.id} className="auto-review-settings-group">
                  <div className="auto-review-settings-group-head">
                    <h4>{group.label}</h4>
                    {canResetGroup(group)
                      ? <button type="button" disabled={disabled} className="auto-review-reset" onClick={() => { resetGroup(group) }}>重置为组合配置</button>
                      : null}
                  </div>
                  <div className="auto-review-settings-group-fields">
                    {group.fields.map(fieldFor).map(renderField)}
                  </div>
                </section>
              ))}
            </div>
            {error === '' ? null : <p role="alert" className="auto-review-error">{error}</p>}
            <div className="auto-review-actions">
              <button type="button" disabled={disabled || !dirty} onClick={() => { void save() }}>{saving ? '保存中…' : '保存'}</button>
              <button type="button" disabled={disabled || !dirty} onClick={discard}>放弃</button>
            </div>
            {snapshot.writable ? null : <p>当前 Settings provider 为只读。</p>}
          </div>
          )
        : null}
    </section>
  )
}

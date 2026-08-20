window.__ModuleLoader__.load({
  id: 'dsh-auto-review',
  factory: (require) => {
    const React = require('react')

    const FIELDS = [
      { key: 'provider', label: '审查 Provider', type: 'text', hint: '留空时复用当前会话的模型路由；必须与 Model 同时设置。' },
      { key: 'model', label: '审查 Model', type: 'text', hint: '留空时复用当前会话的模型路由；必须与 Provider 同时设置。' },
      { key: 'timeoutMs', label: '超时（毫秒）', type: 'number', min: 1, max: 120000 },
      { key: 'maxOutputTokens', label: '最大输出 Tokens', type: 'number', min: 64, max: 4096 },
      { key: 'maxEvidenceBytes', label: '最大证据字节数', type: 'number', min: 4096, max: 1048576 },
      { key: 'maxActionBytes', label: '最大动作参数字节数', type: 'number', min: 1024, max: 262144 },
      { key: 'maxTranscriptEntries', label: '最大上下文条目数', type: 'number', min: 1, max: 500 },
      { key: 'maxEntryBytes', label: '单条上下文字节数', type: 'number', min: 256, max: 65536 },
      { key: 'reviewShell', label: '审查非明确只读 Shell', type: 'boolean' },
      { key: 'reviewNetwork', label: '审查 Web/网络工具', type: 'boolean' },
      { key: 'reviewMcp', label: '审查 MCP 工具', type: 'boolean' },
      { key: 'reviewGenericApproval', label: '审查通用扩展权限', type: 'boolean' },
      { key: 'manualOverride', label: '人工覆盖策略', type: 'select', options: [
        ['denied-and-unavailable', '拒绝或 Reviewer 不可用时询问'],
        ['denied-only', '仅 Guardian 拒绝时询问'],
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
    ]

    const cardStyle = {
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'var(--dsw-alias-bg-layer-2)',
      borderRadius: '12px',
      padding: '16px',
      display: 'flex',
      flexDirection: 'column',
      gap: '14px',
    }
    const fieldStyle = { display: 'flex', flexDirection: 'column', gap: '6px' }
    const inputStyle = {
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'var(--dsw-alias-bg-layer-3)',
      color: 'var(--dsw-alias-label-primary)',
      borderRadius: '8px',
      padding: '8px 10px',
      font: 'inherit',
    }
    const buttonStyle = {
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'var(--dsw-alias-bg-layer-3)',
      color: 'var(--dsw-alias-label-primary)',
      borderRadius: '8px',
      padding: '7px 12px',
      font: 'inherit',
      cursor: 'pointer',
    }

    function valuesToDraft(value) {
      const draft = {}
      for (const field of FIELDS) {
        const current = field.key === 'provider' || field.key === 'model'
          ? value?.route?.[field.key]
          : value?.[field.key]
        draft[field.key] = current === undefined ? '' : String(current)
      }
      return draft
    }

    function validateDraft(draft) {
      const provider = draft.provider.trim()
      const model = draft.model.trim()
      if ((provider === '') !== (model === '')) return 'Provider 和 Model 必须同时设置或同时留空。'
      const parsed = {}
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
      if (parsed.maxActionBytes > parsed.maxEvidenceBytes) return '最大动作参数字节数不能超过最大证据字节数。'
      if (parsed.maxAuditRecordBytes > parsed.auditMaxBytes) return '单条审计记录不能大于审计文件轮转上限。'
      if (!['denied-and-unavailable', 'denied-only', 'never'].includes(parsed.manualOverride)) return '人工覆盖策略无效。'
      if (!['summary', 'full'].includes(parsed.auditDetail)) return '审计详情级别无效。'
      return undefined
    }

    function AutoReviewSettingsCard(props) {
      const snapshot = props.useAutoReviewSettings(value => value)
      const [draft, setDraft] = React.useState(() => valuesToDraft(snapshot.value))
      const [resets, setResets] = React.useState(() => new Set())
      const [touched, setTouched] = React.useState(() => new Set())
      const [dirty, setDirty] = React.useState(false)
      const [saving, setSaving] = React.useState(false)
      const [error, setError] = React.useState('')

      React.useEffect(() => {
        if (!dirty && snapshot.status === 'ready') setDraft(valuesToDraft(snapshot.value))
      }, [snapshot, dirty])

      const edit = (key, value) => {
        setDraft(current => ({ ...current, [key]: value }))
        const field = key === 'provider' || key === 'model' ? 'route' : key
        setResets(current => {
          const next = new Set(current)
          next.delete(field)
          return next
        })
        setTouched(current => new Set(current).add(field))
        setDirty(true)
        setError('')
      }
      const reset = (key) => {
        if (key === 'provider' || key === 'model') {
          const inherited = snapshot.base?.route
          setDraft(current => ({
            ...current,
            provider: inherited?.provider ?? '',
            model: inherited?.model ?? '',
          }))
          setResets(current => new Set(current).add('route'))
          setTouched(current => new Set(current).add('route'))
        } else {
          const inherited = snapshot.base?.[key]
          setDraft(current => ({ ...current, [key]: inherited === undefined ? '' : String(inherited) }))
          setResets(current => new Set(current).add(key))
          setTouched(current => new Set(current).add(key))
        }
        setDirty(true)
        setError('')
      }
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
      return React.createElement('section', { style: cardStyle, 'data-plugin': 'dsh-auto-review' },
        React.createElement('div', null,
          React.createElement('h3', { style: { margin: 0 } }, 'Auto Review'),
          React.createElement('p', { style: { color: 'var(--dsw-alias-label-secondary)' } }, '配置自动权限审查使用的模型路由、超时和证据预算。')),
        ...FIELDS.map(field => React.createElement('label', { key: field.key, style: fieldStyle },
          React.createElement('span', null, field.label),
          field.type === 'select'
            ? React.createElement('select', {
                value: draft[field.key], disabled, style: inputStyle,
                onChange: event => edit(field.key, event.target.value),
              }, ...field.options.map(option => React.createElement('option', { key: option[0], value: option[0] }, option[1])))
            : field.type === 'boolean'
              ? React.createElement('input', {
                  checked: draft[field.key] === 'true', type: 'checkbox', disabled,
                  onChange: event => edit(field.key, event.target.checked ? 'true' : 'false'),
                })
              : React.createElement('input', {
                  value: draft[field.key], type: field.type, min: field.min, max: field.max,
                  disabled, style: inputStyle,
                  onChange: event => edit(field.key, event.target.value),
                }),
          field.hint === undefined ? null : React.createElement('small', { style: { color: 'var(--dsw-alias-label-tertiary)' } }, field.hint),
          React.createElement('button', { type: 'button', disabled, style: { ...buttonStyle, alignSelf: 'flex-start' }, onClick: () => reset(field.key) }, '重置为组合配置'))),
        error === '' ? null : React.createElement('p', { role: 'alert', style: { color: 'var(--dsw-alias-label-error)' } }, error),
        React.createElement('div', { style: { display: 'flex', gap: '8px' } },
          React.createElement('button', { type: 'button', disabled: disabled || !dirty, style: buttonStyle, onClick: save }, saving ? '保存中…' : '保存'),
          React.createElement('button', { type: 'button', disabled: disabled || !dirty, style: buttonStyle, onClick: discard }, '放弃')),
        snapshot.writable ? null : React.createElement('p', null, '当前 Settings provider 为只读。'))
    }

    const inject = ['slots']

    function apply(ctx) {
      ctx.inject(['settingsScope'], (scope) => {
        const settings = scope.settingsScope.bind({ namespace: 'auto-review' })
        const slots = scope.get('slots')
        if (slots === undefined) return
        slots.inject('settings.plugin.item', () => slots.register({
          name: 'settings.plugin.item',
          key: 'auto-review',
          inject: () => ({
            hooks: { autoReviewSettings: settings },
            save: async (draft, resets, touchedFields = Object.keys(draft)) => {
              const before = settings.getSnapshot()
              if (before.status !== 'ready' || !before.writable) throw new Error('settings unavailable')
              const originalUser = JSON.parse(JSON.stringify(before.user ?? {}))
              const resetSet = new Set(resets)
              const touchedSet = new Set(touchedFields.map(field => field === 'provider' || field === 'model' ? 'route' : field))
              const operations = []
              const desiredRoute = draft.provider.trim() === ''
                ? undefined
                : { provider: draft.provider.trim(), model: draft.model.trim() }
              const currentRoute = before.value?.route
              const routeChanged = JSON.stringify(desiredRoute) !== JSON.stringify(currentRoute)
              if (touchedSet.has('route') && (resetSet.has('route') || routeChanged)) {
                operations.push(resetSet.has('route') || desiredRoute === undefined
                  ? { field: 'route', kind: 'unset' }
                  : { field: 'route', kind: 'set', value: desiredRoute })
              }

              const numericOperations = []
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
                const currentAction = before.value?.maxActionBytes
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
                const currentRecordLimit = before.value?.maxAuditRecordBytes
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

              const verifyOperations = (snapshot, expected) => {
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
                const restore = [...new Set(operations.map(operation => operation.field))].reverse().map(field => (
                  Object.prototype.hasOwnProperty.call(originalUser, field)
                    ? { field, kind: 'set', value: originalUser[field] }
                    : { field, kind: 'unset' }
                ))
                for (const operation of restore) {
                  if (operation.kind === 'unset') await settings.unset(operation.field)
                  else await settings.set(operation.field, operation.value)
                }
                verifyOperations(settings.getSnapshot(), restore)
              }
              try {
                for (const operation of operations) {
                  if (operation.kind === 'unset') await settings.unset(operation.field)
                  else await settings.set(operation.field, operation.value)
                }
                verifyOperations(settings.getSnapshot(), operations)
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

    return { inject, apply }
  },
})

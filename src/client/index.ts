import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import autoReviewRemote from 'dsh-auto-review-plugin/remote'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-plugins/client'
import { AutoReviewSettingsCard } from './AutoReviewSettingsCard.js'
import {
  FIELDS,
  hasOwn,
  narrowSnapshot,
  type Draft,
  type SettingOperation,
  type SettingsSnapshot,
  type SettingsValue,
} from './settings-controller.js'
import { installAutoReviewPresentation } from './presentation.js'
import { LiveAutoReviewCard } from './LiveAutoReviewCard.js'
import { installAutoReviewStyles } from './styles.js'

const inject = ['slots', 'remote', 'timer']
// TODO(dsh-session-events): Restore `conversationEvents` as a hard dependency together with
// installAutoReviewPresentation(ctx) when DSH supports ignorable third-party Session events.

async function apply(ctx: ClientContext): Promise<void> {
  const disposeRemote = await ctx.remote.$mount(autoReviewRemote)
  ctx.effect(() => disposeRemote, 'auto-review live Remote')
  const liveRemote = ctx.get('remote.autoReviewLive') as ClientContext['remote']['autoReviewLive'] | undefined
  if (liveRemote === undefined) throw new Error('auto-review Client Remote namespace was not mounted')
  const scheduleInterval = ctx.interval.bind(ctx)
  installAutoReviewStyles(ctx)

  // TODO(dsh-session-events): Restore the legacy Chat/Tool View/Trajectory projection after DSH
  // supports ignorable third-party Session events across persistence and Client replay.
  // installAutoReviewPresentation(ctx)
  void installAutoReviewPresentation

  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock',
    id: 'auto-review-live',
    order: -10,
    inject: sessionId => ({
      openLiveReview: watcherId => liveRemote.open(sessionId, watcherId),
      pollLiveReview: watcherId => liveRemote.poll(sessionId, watcherId),
      closeLiveReview: watcherId => liveRemote.close(sessionId, watcherId),
      scheduleInterval,
    }),
  }, LiveAutoReviewCard))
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
            const overridden = hasOwn(before.user, field.key)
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
            const overridden = hasOwn(before.user, field.key)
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
              const isOverride = hasOwn(snapshot.user, operation.field)
              if (operation.kind === 'unset') {
                if (isOverride) throw new Error(`settings reset did not land: ${operation.field}`)
              } else if (!isOverride || JSON.stringify(snapshot.value?.[operation.field]) !== JSON.stringify(operation.value)) {
                throw new Error(`settings write did not land: ${operation.field}`)
              }
            }
          }
          const rollback = async () => {
            const restore: SettingOperation[] = [...new Set(operations.map(operation => operation.field))].reverse().map<SettingOperation>(field => (
              hasOwn(originalUser, field)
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

export { inject, apply, installAutoReviewPresentation }

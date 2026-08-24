import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId, type Session } from '@deepseek-ai/dsh-session'
import type { ApprovalRequest } from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-fs'
import { MessageId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-tools'
import type { ConfigInput } from './config.js'
import type { OrchestrationResult } from './orchestrator.js'
import type { ReviewTarget } from './targets.js'
import {
  Config,
  SettingsConfig,
  SETTINGS_NAMESPACE,
  configToSettings,
  createConfigController,
  settingsToConfig,
  validateResolvedSettings,
} from './config.js'
import { createAuditWriter } from './audit.js'
import { findPlannedAction, sandboxEscalationTarget } from './evidence.js'
import { deepFreeze } from './freeze.js'
import { orchestrateReview } from './orchestrator.js'
import { createPendingTargetStore } from './pending-targets.js'
import { LiveReviewHub } from './live-review.js'
import { AutoReviewLiveRemote } from './live-remote.js'
import { restoreAuditUpdates } from './review-restore.js'
import {
  classifyProactiveTarget,
  createExtensionTarget,
  createSandboxTarget,
  isTargetReviewReason,
  targetReviewReason,
} from './targets.js'
export {
  AUTO_REVIEW_COMPLETED,
  AUTO_REVIEW_END_EVENT,
  AUTO_REVIEW_STARTED,
  AUTO_REVIEW_START_EVENT,
  AUTO_REVIEW_STATUS_EVENT,
} from './events.js'

export const name = 'dsh-auto-review'
export const inject = ['llm', 'approval', 'permissionPresets', 'sandboxPolicy', 'sessions', 'tools'] as const
export { Config }

function injectNotice(agent: Agent, text: string): void {
  agent.inject(deepFreeze({
    id: MessageId(`auto-review-notice-${randomUUID()}`),
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind: 'plugin',
      plugin: 'dsh-auto-review',
      form: 'notice',
      summary: text,
    },
  }))
}

function logDecision(ctx: Context, request: ApprovalRequest, result: OrchestrationResult): void {
  ctx.logger?.info?.('auto-review decision', {
    reviewId: result.record.reviewId,
    sessionId: request.agent.session.id,
    callId: request.callId ?? null,
    toolName: request.toolName,
    outcome: result.approvalOutcome,
    guardianStatus: result.guardian.status,
    riskLevel: result.guardian.riskLevel,
    userAuthorization: result.guardian.userAuthorization,
    manualOverride: result.manualOverride.outcome,
    auditPersisted: result.audit.persisted,
    durationMs: result.record.durationMs,
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function strictlyWider(current: string, requested: string): boolean {
  return current === 'read-only'
    ? requested === 'workspace-write' || requested === 'danger-full-access'
    : current === 'workspace-write' && requested === 'danger-full-access'
}

function sandboxTargetFor(session: Session, request: ApprovalRequest, sandboxPolicy: Context['sandboxPolicy']): ReviewTarget | undefined {
  const parsedReason = sandboxEscalationTarget(request)
  if (parsedReason === undefined) return undefined
  const plannedAction = findPlannedAction(session, request)
  if (plannedAction === undefined) throw new Error('auto-review: exact sandbox action is unavailable')
  const args = plannedAction.arguments
  if (!isRecord(args)
    || args.sandbox_permissions !== parsedReason.mode
    || typeof args.justification !== 'string' || args.justification.trim() === '') {
    throw new Error('auto-review: logged tool arguments do not prove the requested sandbox escalation')
  }
  const exactReason = `escalate sandbox to ${args.sandbox_permissions}: ${args.justification}`
  if (request.reason !== exactReason) throw new Error('auto-review: sandbox escalation reason does not exactly match logged arguments')
  const policy = sandboxPolicy.resolve({ session })
  if (!strictlyWider(policy.mode, parsedReason.mode)) {
    throw new Error(`auto-review: sandbox target ${parsedReason.mode} is not wider than ${policy.mode}`)
  }
  return createSandboxTarget({
    session,
    request,
    plannedAction,
    parsedArguments: args,
    policy,
    sandboxTarget: parsedReason.mode,
  })
}

function track<T>(active: Set<Promise<unknown>>, operation: Promise<T>): Promise<T> {
  active.add(operation)
  void operation.then(
    () => active.delete(operation),
    () => active.delete(operation),
  )
  return operation
}

export async function apply(ctx: Context, inputConfig: ConfigInput = {}): Promise<void> {
  const configs = createConfigController(inputConfig)
  const lifecycle = new AbortController()
  const active = new Set<Promise<unknown>>()
  const pendingTargets = createPendingTargetStore<Session, ReviewTarget, AbortSignal>()
  const audit = createAuditWriter({ logger: ctx.logger })
  const live = new LiveReviewHub()
  await ctx.plugin(AutoReviewLiveRemote, {
    hub: live,
    enabled: (sessionId) => {
      const session = ctx.sessions.get(SessionId(sessionId))
      return session !== undefined && ctx.permissionPresets.current(session.events) === 'auto-review'
    },
    restore: async (sessionId) => {
      const record = await audit.latest(sessionId, configs.get())
      return record === undefined ? undefined : restoreAuditUpdates(record)
    },
  })

  ctx.effect(() => async () => {
    lifecycle.abort(new Error('auto-review plugin disposed'))
    pendingTargets.clear()
    live.clear()
    await Promise.allSettled(active)
    await audit.dispose()
  }, 'auto-review: abort and drain active reviews and audit')

  ctx.inject(['settings'], (settingsCtx) => {
    const scope = settingsCtx.settings.register(SETTINGS_NAMESPACE, SettingsConfig, {
      base: configToSettings(configs.base()),
      applies: 'live',
      validate: validateResolvedSettings,
    })
    const owner = configs.claim(settingsToConfig(scope.get()))
    settingsCtx.effect(() => {
      const disposeWatch = scope.watch(next => owner.update(settingsToConfig(next)))
      return () => {
        disposeWatch()
        owner.release()
      }
    }, 'auto-review: live settings')
  })

  ctx.on('tools/pre-execute', async (exec, next) => {
    const agent = exec.agent
    if (agent === undefined || ctx.permissionPresets.current(agent.session.events) !== 'auto-review') return next()
    const config = configs.get()
    const policy = ctx.sandboxPolicy.resolve({ session: agent.session })
    const environment = {
      cwd: agent.session.header?.cwd ?? policy.workspaceRoot,
      workspaceRoot: policy.workspaceRoot,
    }
    const target = await classifyProactiveTarget(exec, environment, config, ctx.get('fs'))
    if (target === undefined) return next()
    const downstream = await next()
    if (downstream.kind !== 'allow') return downstream
    exec.signal.throwIfAborted()
    pendingTargets.issue(agent.session, exec.callId, target, exec.signal)
    return { kind: 'ask', reason: targetReviewReason(target) }
  }, { prepend: true })

  ctx.on('tools/result', (exec) => {
    if (exec.agent !== undefined) pendingTargets.discard(exec.agent.session, exec.callId)
  })

  ctx.on('approval/request', (request, next) => {
    const session = request.agent.session
    if (ctx.permissionPresets.current(session.events) !== 'auto-review') return next()
    const config = configs.get()
    let target
    try {
      if (isTargetReviewReason(request.reason)) {
        if (request.callId === undefined || request.signal === undefined) return Promise.resolve('unavailable')
        target = pendingTargets.consume(session, request.callId, request.signal)
        if (target === undefined || target.toolName !== request.toolName) return Promise.resolve('unavailable')
      } else {
        target = sandboxTargetFor(session, request, ctx.sandboxPolicy)
        if (target === undefined) {
          if (!config.reviewGenericApproval) return next()
          const plannedAction = findPlannedAction(session, request, { required: false })
          const policy = ctx.sandboxPolicy.resolve({ session })
          target = createExtensionTarget({ session, request, plannedAction, policy })
        }
      }
    } catch (error) {
      ctx.logger?.warn?.(`auto-review target construction failed: ${error instanceof Error ? error.message : String(error)}`)
      if (!request.signal?.aborted && !lifecycle.signal.aborted) {
        injectNotice(request.agent, 'Auto-review denied this operation because its exact target could not be proven.')
      }
      return Promise.resolve(request.signal?.aborted || lifecycle.signal.aborted ? 'cancelled' : 'unavailable')
    }

    const operation = orchestrateReview({
      ctx,
      request,
      requestApproval: next,
      target,
      config,
      lifecycleSignal: lifecycle.signal,
      audit,
      live,
    }).then((result) => {
      if (request.signal?.aborted || lifecycle.signal.aborted) return 'cancelled'
      logDecision(ctx, request, result)
      return result.approvalOutcome
    }, (error) => {
      ctx.logger?.error?.(`auto-review orchestration failed: ${error instanceof Error ? error.message : String(error)}`)
      if (!request.signal?.aborted && !lifecycle.signal.aborted) {
        injectNotice(request.agent, 'Auto-review denied this operation because its safety review failed.')
      }
      return request.signal?.aborted || lifecycle.signal.aborted ? 'cancelled' : 'unavailable'
    })
    return track(active, operation)
  }, { prepend: true })
}

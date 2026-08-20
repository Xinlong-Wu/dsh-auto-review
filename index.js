import { randomUUID } from 'node:crypto'
import {
  Config,
  SettingsConfig,
  SETTINGS_NAMESPACE,
  configToSettings,
  createConfigController,
  settingsToConfig,
  validateResolvedSettings,
} from './lib/config.js'
import { createAuditWriter } from './lib/audit.js'
import { findPlannedAction, sandboxEscalationTarget } from './lib/evidence.js'
import { deepFreeze } from './lib/freeze.js'
import { orchestrateReview } from './lib/orchestrator.js'
import { createPendingTargetStore } from './lib/pending-targets.js'
import {
  classifyProactiveTarget,
  createExtensionTarget,
  createSandboxTarget,
  targetTokenReason,
  tokenFromReason,
} from './lib/targets.js'
export { AUTO_REVIEW_COMPLETED, AUTO_REVIEW_STARTED } from './lib/events.js'

export const name = 'dsh-auto-review'
export const inject = ['llm', 'approval', 'permissionPresets', 'sandboxPolicy', 'tools']
export { Config }

function denialNotice(result) {
  if (result.guardian.riskLevel !== null) {
    return `Auto-review denied this operation (risk: ${result.guardian.riskLevel}, authorization: ${result.guardian.userAuthorization}).`
  }
  return 'Auto-review denied this operation because the review could not be completed safely.'
}

function injectNotice(agent, text) {
  agent.inject(deepFreeze({
    id: `auto-review-notice-${randomUUID()}`,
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

function logDecision(ctx, request, result) {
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

function strictlyWider(current, requested) {
  return current === 'read-only'
    ? requested === 'workspace-write' || requested === 'danger-full-access'
    : current === 'workspace-write' && requested === 'danger-full-access'
}

function sandboxTargetFor(session, request, sandboxPolicy) {
  const parsedReason = sandboxEscalationTarget(request)
  if (parsedReason === undefined) return undefined
  const plannedAction = findPlannedAction(session, request)
  const args = plannedAction.arguments
  if (typeof args !== 'object' || args === null || Array.isArray(args)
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

function track(active, operation) {
  active.add(operation)
  void operation.then(
    () => active.delete(operation),
    () => active.delete(operation),
  )
  return operation
}

export function apply(ctx, inputConfig = {}) {
  const configs = createConfigController(inputConfig)
  const lifecycle = new AbortController()
  const active = new Set()
  const pendingTargets = createPendingTargetStore()
  const audit = createAuditWriter({ logger: ctx.logger })

  ctx.effect(() => async () => {
    lifecycle.abort(new Error('auto-review plugin disposed'))
    pendingTargets.clear()
    await Promise.allSettled([...active])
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
    const token = pendingTargets.issue(agent.session, exec.callId, target)
    return { kind: 'ask', reason: targetTokenReason(token) }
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
      const token = tokenFromReason(request.reason)
      if (token !== undefined) {
        if (request.callId === undefined) return Promise.resolve('unavailable')
        target = pendingTargets.consume(session, request.callId, token)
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
      target,
      config,
      lifecycleSignal: lifecycle.signal,
      audit,
      userQuestions: ctx.get('userQuestions'),
    }).then((result) => {
      if (request.signal?.aborted || lifecycle.signal.aborted) return 'cancelled'
      logDecision(ctx, request, result)
      if (result.approvalOutcome === 'rejected' || result.approvalOutcome === 'unavailable') {
        injectNotice(request.agent, denialNotice(result))
      }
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

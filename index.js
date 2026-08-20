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
import { buildEvidence, sandboxEscalationTarget } from './lib/evidence.js'
import { deepFreeze } from './lib/freeze.js'
import { reviewEvidence } from './lib/reviewer.js'

export const name = 'dsh-auto-review'
export const inject = ['llm', 'approval', 'permissionPresets', 'sandboxPolicy']
export { Config }

function denialNotice(result) {
  if (result.decision !== undefined) {
    return `Auto-review denied this escalation (risk: ${result.decision.risk_level}, authorization: ${result.decision.user_authorization}).`
  }
  return 'Auto-review denied this escalation because the review could not be completed safely.'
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
  const fields = {
    sessionId: request.agent.session.id,
    toolName: request.toolName,
    outcome: result.approvalOutcome,
    durationMs: result.durationMs ?? 0,
    ...(result.decision === undefined ? {} : {
      riskLevel: result.decision.risk_level,
      userAuthorization: result.decision.user_authorization,
    }),
    ...(result.failure === undefined ? {} : { failure: result.failure }),
  }
  ctx.logger?.info?.('auto-review decision', fields)
}

export function apply(ctx, inputConfig = {}) {
  const configs = createConfigController(inputConfig)
  const lifecycle = new AbortController()
  const active = new Set()

  ctx.effect(() => async () => {
    lifecycle.abort(new Error('auto-review plugin disposed'))
    await Promise.allSettled([...active])
  }, 'auto-review: abort and drain active reviews')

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

  const handle = async (request) => {
    const session = request.agent.session
    let evidence
    try {
      evidence = buildEvidence({
        session,
        request,
        sandboxPolicy: ctx.sandboxPolicy,
        config: configs.get(),
      })
    } catch (error) {
      const result = {
        approvalOutcome: request.signal?.aborted || lifecycle.signal.aborted ? 'cancelled' : 'unavailable',
        failure: 'invalid-review-evidence',
        error: error instanceof Error ? error.message : String(error),
      }
      if (!request.signal?.aborted && !lifecycle.signal.aborted) {
        logDecision(ctx, request, result)
        injectNotice(request.agent, denialNotice(result))
      }
      return result.approvalOutcome
    }

    const result = await reviewEvidence({
      llm: ctx.llm,
      session,
      requestSignal: request.signal,
      lifecycleSignal: lifecycle.signal,
      evidence,
      config: configs.get(),
    })
    if (request.signal?.aborted || lifecycle.signal.aborted) return 'cancelled'
    logDecision(ctx, request, result)
    if (result.approvalOutcome === 'rejected' || result.approvalOutcome === 'unavailable') {
      injectNotice(request.agent, denialNotice(result))
    }
    return result.approvalOutcome
  }

  ctx.on('approval/request', (request, next) => {
    const session = request.agent.session
    if (ctx.permissionPresets.current(session.events) !== 'auto-review') return next()
    if (sandboxEscalationTarget(request) === undefined) return next()
    const operation = handle(request)
    active.add(operation)
    void operation.then(
      () => active.delete(operation),
      () => active.delete(operation),
    )
    return operation
  }, { prepend: true })
}

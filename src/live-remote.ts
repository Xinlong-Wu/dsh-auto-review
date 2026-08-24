import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { LiveReviewHub } from './live-review.js'
import type { LiveReviewPollResult, LiveReviewUpdate } from './live-contract.js'

export interface AutoReviewLiveRemoteConfig {
  readonly hub: LiveReviewHub
  readonly enabled: (sessionId: string) => boolean
  readonly restore: (sessionId: string) => Promise<readonly LiveReviewUpdate[] | undefined>
}

export class AutoReviewLiveRemote extends TypertRemoteService {
  private readonly restoring = new Map<string, Promise<void>>()

  constructor(ctx: Context, private readonly config: AutoReviewLiveRemoteConfig) {
    super(ctx, 'autoReviewLive')
  }

  private async restore(sessionId: string): Promise<void> {
    if (this.config.hub.hasState(sessionId)) return
    let operation = this.restoring.get(sessionId)
    if (operation === undefined) {
      operation = this.config.restore(sessionId).then((updates) => {
        if (updates !== undefined) this.config.hub.restore(updates)
      }).catch((error: unknown) => {
        this.ctx.logger?.warn?.(`auto-review persisted card restore failed: ${error instanceof Error ? error.message : String(error)}`)
      }).finally(() => {
        this.restoring.delete(sessionId)
      })
      this.restoring.set(sessionId, operation)
    }
    await operation
  }

  @Remote
  async open(sessionId: string, watcherId: string): Promise<{ readonly opened: true }> {
    const enabled = this.config.enabled(sessionId)
    if (enabled) await this.restore(sessionId)
    this.config.hub.open(sessionId, watcherId, enabled)
    return { opened: true }
  }

  @Remote
  async poll(sessionId: string, watcherId: string): Promise<LiveReviewPollResult> {
    return this.config.hub.poll(sessionId, watcherId)
  }

  @Remote
  async close(sessionId: string, watcherId: string): Promise<{ readonly closed: true }> {
    this.config.hub.close(sessionId, watcherId)
    return { closed: true }
  }
}

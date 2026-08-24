import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { LiveReviewHub } from './live-review.js'
import type { LiveReviewPollResult } from './live-contract.js'

export interface AutoReviewLiveRemoteConfig {
  readonly hub: LiveReviewHub
}

export class AutoReviewLiveRemote extends TypertRemoteService {
  constructor(ctx: Context, private readonly config: AutoReviewLiveRemoteConfig) {
    super(ctx, 'autoReviewLive')
  }

  @Remote
  async open(sessionId: string, watcherId: string): Promise<{ readonly opened: true }> {
    this.config.hub.open(sessionId, watcherId)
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

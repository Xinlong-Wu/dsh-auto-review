import type { LiveReviewPollResult, LiveReviewUpdate } from './live-contract.js'

const MAX_WATCHERS = 64
const MAX_QUEUE_UPDATES = 16
const WATCHER_TTL_MS = 120_000
const MAX_ID_LENGTH = 256

export interface LiveReviewPublisher {
  publish(update: LiveReviewUpdate): void
}

interface Watcher {
  readonly sessionId: string
  readonly watcherId: string
  readonly queue: LiveReviewUpdate[]
  touchedAt: number
}

function validateId(value: string, label: string): void {
  if (value.trim() === '' || value.length > MAX_ID_LENGTH) throw new Error(`auto-review live ${label} is invalid`)
}

function watcherKey(sessionId: string, watcherId: string): string {
  return `${sessionId}\u0000${watcherId}`
}

export class LiveReviewHub {
  private readonly watchers = new Map<string, Watcher>()

  constructor(private readonly now: () => number = Date.now) {}

  open(sessionId: string, watcherId: string): void {
    validateId(sessionId, 'sessionId')
    validateId(watcherId, 'watcherId')
    this.prune()
    const key = watcherKey(sessionId, watcherId)
    if (!this.watchers.has(key) && this.watchers.size >= MAX_WATCHERS) this.evictOldest()
    this.watchers.set(key, { sessionId, watcherId, queue: [], touchedAt: this.now() })
  }

  poll(sessionId: string, watcherId: string): LiveReviewPollResult {
    validateId(sessionId, 'sessionId')
    validateId(watcherId, 'watcherId')
    this.prune()
    const watcher = this.watchers.get(watcherKey(sessionId, watcherId))
    if (watcher === undefined) return { status: 'missing', updates: [] }
    watcher.touchedAt = this.now()
    const updates = watcher.queue.splice(0, watcher.queue.length)
    return { status: 'ready', updates }
  }

  close(sessionId: string, watcherId: string): void {
    validateId(sessionId, 'sessionId')
    validateId(watcherId, 'watcherId')
    this.watchers.delete(watcherKey(sessionId, watcherId))
  }

  publish(update: LiveReviewUpdate): void {
    this.prune()
    for (const watcher of this.watchers.values()) {
      if (watcher.sessionId !== update.sessionId) continue
      watcher.queue.push(update)
      if (watcher.queue.length > MAX_QUEUE_UPDATES) watcher.queue.splice(0, watcher.queue.length - MAX_QUEUE_UPDATES)
    }
  }

  clear(): void {
    this.watchers.clear()
  }

  private prune(): void {
    const staleBefore = this.now() - WATCHER_TTL_MS
    for (const [watcherId, watcher] of this.watchers) {
      if (watcher.touchedAt < staleBefore) this.watchers.delete(watcherId)
    }
  }

  private evictOldest(): void {
    let oldest: Watcher | undefined
    for (const watcher of this.watchers.values()) {
      if (oldest === undefined || watcher.touchedAt < oldest.touchedAt) oldest = watcher
    }
    if (oldest !== undefined) this.watchers.delete(watcherKey(oldest.sessionId, oldest.watcherId))
  }
}

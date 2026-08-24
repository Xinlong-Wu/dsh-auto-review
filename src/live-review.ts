import type { LiveReviewPollResult, LiveReviewUpdate } from './live-contract.js'

const MAX_WATCHERS = 64
const MAX_RETAINED_SESSIONS = 64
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

interface RetainedReview {
  readonly sessionId: string
  readonly start: Extract<LiveReviewUpdate, { kind: 'start' }>
  readonly status?: Extract<LiveReviewUpdate, { kind: 'status' }>
  readonly end?: Extract<LiveReviewUpdate, { kind: 'end' }>
  touchedAt: number
}

function validateId(value: string, label: string): void {
  if (value.trim() === '' || value.length > MAX_ID_LENGTH) throw new Error(`auto-review live ${label} is invalid`)
}

function watcherKey(sessionId: string, watcherId: string): string {
  return `${sessionId}\u0000${watcherId}`
}

function replayUpdates(review: RetainedReview): LiveReviewUpdate[] {
  return [review.start, ...(review.status === undefined ? [] : [review.status]), ...(review.end === undefined ? [] : [review.end])]
}

function restoredReview(updates: readonly LiveReviewUpdate[], now: number): RetainedReview | undefined {
  const start = updates.find((update): update is Extract<LiveReviewUpdate, { kind: 'start' }> => update.kind === 'start')
  if (start === undefined) return undefined
  let status: Extract<LiveReviewUpdate, { kind: 'status' }> | undefined
  let end: Extract<LiveReviewUpdate, { kind: 'end' }> | undefined
  for (const update of updates) {
    if (update.sessionId !== start.sessionId || update.data.reviewId !== start.data.reviewId) continue
    if (update.kind === 'status') status = update
    if (update.kind === 'end') end = update
  }
  return { sessionId: start.sessionId, start, status, end, touchedAt: now }
}

export class LiveReviewHub {
  private readonly watchers = new Map<string, Watcher>()
  private readonly retained = new Map<string, RetainedReview>()

  constructor(private readonly now: () => number = Date.now) {}

  hasState(sessionId: string): boolean {
    validateId(sessionId, 'sessionId')
    return this.retained.has(sessionId)
  }

  restore(updates: readonly LiveReviewUpdate[]): boolean {
    const candidate = restoredReview(updates, this.now())
    if (candidate === undefined) return false
    validateId(candidate.sessionId, 'sessionId')
    const current = this.retained.get(candidate.sessionId)
    if (current !== undefined && current.start.data.startedAt >= candidate.start.data.startedAt) return false
    this.retain(candidate)
    return true
  }

  open(sessionId: string, watcherId: string, replay = true): void {
    validateId(sessionId, 'sessionId')
    validateId(watcherId, 'watcherId')
    this.pruneWatchers()
    const key = watcherKey(sessionId, watcherId)
    if (!this.watchers.has(key) && this.watchers.size >= MAX_WATCHERS) this.evictOldestWatcher()
    const retained = this.retained.get(sessionId)
    if (retained !== undefined) retained.touchedAt = this.now()
    this.watchers.set(key, {
      sessionId,
      watcherId,
      queue: !replay || retained === undefined ? [] : replayUpdates(retained),
      touchedAt: this.now(),
    })
  }

  poll(sessionId: string, watcherId: string): LiveReviewPollResult {
    validateId(sessionId, 'sessionId')
    validateId(watcherId, 'watcherId')
    this.pruneWatchers()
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
    validateId(update.sessionId, 'sessionId')
    this.pruneWatchers()
    const current = this.retained.get(update.sessionId)
    let accepted = false
    if (update.kind === 'start') {
      if (current === undefined || update.data.startedAt >= current.start.data.startedAt) {
        this.retain({ sessionId: update.sessionId, start: update, touchedAt: this.now() })
        accepted = true
      }
    } else if (current !== undefined && current.start.data.reviewId === update.data.reviewId) {
      this.retain({
        ...current,
        ...(update.kind === 'status' ? { status: update } : { end: update }),
        touchedAt: this.now(),
      })
      accepted = true
    }
    if (!accepted) return
    for (const watcher of this.watchers.values()) {
      if (watcher.sessionId !== update.sessionId) continue
      watcher.queue.push(update)
      if (watcher.queue.length > MAX_QUEUE_UPDATES) watcher.queue.splice(0, watcher.queue.length - MAX_QUEUE_UPDATES)
    }
  }

  clear(): void {
    this.watchers.clear()
    this.retained.clear()
  }

  private retain(review: RetainedReview): void {
    if (!this.retained.has(review.sessionId) && this.retained.size >= MAX_RETAINED_SESSIONS) this.evictOldestReview()
    this.retained.set(review.sessionId, review)
  }

  private pruneWatchers(): void {
    const staleBefore = this.now() - WATCHER_TTL_MS
    for (const [watcherId, watcher] of this.watchers) {
      if (watcher.touchedAt < staleBefore) this.watchers.delete(watcherId)
    }
  }

  private evictOldestWatcher(): void {
    let oldest: Watcher | undefined
    for (const watcher of this.watchers.values()) {
      if (oldest === undefined || watcher.touchedAt < oldest.touchedAt) oldest = watcher
    }
    if (oldest !== undefined) this.watchers.delete(watcherKey(oldest.sessionId, oldest.watcherId))
  }

  private evictOldestReview(): void {
    let oldest: RetainedReview | undefined
    for (const review of this.retained.values()) {
      if (oldest === undefined || review.touchedAt < oldest.touchedAt) oldest = review
    }
    if (oldest !== undefined) this.retained.delete(oldest.sessionId)
  }
}

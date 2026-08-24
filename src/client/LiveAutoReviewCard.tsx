import { useEffect, useState, type ReactElement } from 'react'
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import type {} from '@deepseek-ai/cordis-plugin-timer'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { LiveReviewUpdate } from '../live-contract.js'
import type { AutoReviewViewState } from './review.js'
import { AutoReviewStateCard } from './AutoReviewCard.js'

const watcherInstance = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
let watcherSequence = 0

function nextWatcherId(sessionId: string): string {
  watcherSequence += 1
  return `auto-review-live:${watcherInstance}:${String(watcherSequence)}:${sessionId}`.slice(0, 256)
}

export function applyLiveUpdate(state: AutoReviewViewState | null, update: LiveReviewUpdate): AutoReviewViewState | null {
  if (update.kind === 'start') {
    return Object.freeze({ start: update.data, startSeq: 0, phase: 'reviewing' })
  }
  if (state === null || state.start.reviewId !== update.data.reviewId) return state
  if (update.kind === 'status') return Object.freeze({ ...state, phase: update.data.phase })
  return Object.freeze({ ...state, phase: 'completed', end: update.data, endSeq: 0 })
}

export function LiveAutoReviewCard({ ctx, sessionId }: { readonly ctx: ClientContext; readonly sessionId: string }): ReactElement | null {
  const [state, setState] = useState<AutoReviewViewState | null>(null)

  useEffect(() => {
    const watcherId = nextWatcherId(sessionId)
    let disposed = false
    let polling = false

    const open = async (): Promise<void> => {
      const result = await ctx.remote.autoReviewLive.open(sessionId, watcherId)
      if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`)
    }
    const poll = async (): Promise<void> => {
      if (disposed || polling) return
      polling = true
      try {
        const result = await ctx.remote.autoReviewLive.poll(sessionId, watcherId)
        if (!result.ok || disposed) return
        if (result.value.status === 'missing') {
          setState(null)
          await open()
          return
        }
        if (result.value.updates.length > 0) {
          setState(current => result.value.updates.reduce(applyLiveUpdate, current))
        }
      } catch {
        // The next interval retries; UI transport failures never affect Guardian authorization.
      } finally {
        polling = false
      }
    }

    setState(null)
    void open().catch(() => {})
    const disposeInterval = ctx.interval(() => { void poll() }, 250)
    return () => {
      disposed = true
      disposeInterval()
      void ctx.remote.autoReviewLive.close(sessionId, watcherId)
    }
  }, [ctx, sessionId])

  return state === null ? null : <AutoReviewStateCard key={state.start.reviewId} state={state} />
}

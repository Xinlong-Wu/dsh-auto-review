import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
import { AutoReviewFallbackCard } from './AutoReviewFallbackCard.js'
import { AutoReviewToolView } from './AutoReviewToolView.js'
import {
  autoReviewFallbackChatDefinition,
  autoReviewNativeChatDefinition,
  autoReviewTrajectoryDefinition,
  setNativeAutoReviewChatEnabled,
} from './review.js'
import { STYLE, STYLE_ID } from './styles.js'

export function installAutoReviewPresentation(ctx: ClientContext): void {
  const lifecycleDisposers: Array<() => void> = [
    ctx.conversationEvents.register(autoReviewTrajectoryDefinition),
    ctx.conversationEvents.register(autoReviewFallbackChatDefinition),
    ctx.slots.inject('conversation.chat.node', () =>
      ctx.slots.register({ name: 'conversation.chat.node', key: 'auto-review' }, AutoReviewFallbackCard)),
    ctx.slots.inject('tool.call.toolview', () => {
      const nativeDisposers: Array<() => void> = []
      setNativeAutoReviewChatEnabled(true)
      try {
        nativeDisposers.push(ctx.conversationEvents.register(autoReviewNativeChatDefinition))
        nativeDisposers.push(ctx.slots.register({ name: 'tool.call.toolview', key: 'auto_review' }, AutoReviewToolView))
      } catch (error) {
        setNativeAutoReviewChatEnabled(false)
        while (nativeDisposers.length > 0) nativeDisposers.pop()?.()
        throw error
      }
      return () => {
        setNativeAutoReviewChatEnabled(false)
        while (nativeDisposers.length > 0) nativeDisposers.pop()?.()
      }
    }),
  ]
  ctx.effect(() => {
    if (typeof document === 'undefined') return () => {}
    if (document.getElementById(STYLE_ID) !== null) return () => {}
    const style = document.createElement('style')
    style.id = STYLE_ID
    style.dataset.plugin = 'dsh-auto-review'
    style.textContent = STYLE
    document.head.appendChild(style)
    return () => { style.remove() }
  }, 'auto-review: Client styles')
  ctx.effect(() => () => {
    setNativeAutoReviewChatEnabled(false)
    while (lifecycleDisposers.length > 0) lifecycleDisposers.pop()?.()
  }, 'auto-review: presentation lifecycle')
}

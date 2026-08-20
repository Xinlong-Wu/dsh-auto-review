import { deepFreeze } from './freeze.js'

export const AUTO_REVIEW_STARTED = 'auto-review/started'
export const AUTO_REVIEW_COMPLETED = 'auto-review/completed'

export function emitObserved(ctx, name, payload) {
  const frozen = deepFreeze(payload)
  const callbacks = ctx.events?.dispatch?.('emit', [name, frozen]) ?? []
  for (const callback of callbacks) {
    try {
      const returned = callback(frozen)
      void Promise.resolve(returned).catch((error) => {
        ctx.logger?.warn?.(`auto-review observer ${name} rejected: ${error instanceof Error ? error.message : String(error)}`)
      })
    } catch (error) {
      ctx.logger?.warn?.(`auto-review observer ${name} threw: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return frozen
}

import { useState, type ReactElement } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { detailRows, statusLabel } from './review.js'

export function AutoReviewFallbackCard(props: PropsRuntime<'conversation.chat.node', 'auto-review'>): ReactElement {
  const [open, setOpen] = useState(false)
  const state = props.node.data
  return (
    <section className="auto-review-card" data-auto-review-id={state.start.reviewId}>
      <button
        type="button"
        className="auto-review-disclosure"
        aria-expanded={open}
        aria-label={`${open ? 'Collapse' : 'Expand'} Guardian Review`}
        onClick={() => { setOpen(value => !value) }}
      >
        <span className="auto-review-disclosure-title">Guardian Review</span>
        <span className="auto-review-disclosure-summary">{state.start.targetSummary}</span>
        <span className="auto-review-badge">{statusLabel(state)}</span>
        <span className="auto-review-chevron" data-open={open} aria-hidden="true">⌄</span>
      </button>
      {open
        ? (
          <div className="auto-review-body">
            <dl className="auto-review-grid">
              {detailRows(state).flatMap(([label, value]) => [
                <dt key={`${label}-term`}>{label}</dt>,
                <dd key={`${label}-value`}>{value}</dd>,
              ])}
            </dl>
          </div>
          )
        : null}
    </section>
  )
}

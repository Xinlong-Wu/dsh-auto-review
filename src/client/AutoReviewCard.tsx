import { useState, type ReactElement } from 'react'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { ToolResultNode } from '@deepseek-ai/dsh-client-runtime/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { detailRows, statusLabel } from './review.js'
import type { AutoReviewViewState } from './review.js'

interface AutoReviewToolData {
  readonly summary: string
  readonly toolName: string
  readonly targetKind: string
  readonly phase: string
  readonly trajectoryEnabled?: boolean
}

type AutoReviewCardProps = PropsRuntime<'conversation.chat.node', 'auto-review'> | ToolCallViewProps

function isToolViewProps(props: AutoReviewCardProps): props is ToolCallViewProps {
  return 'block' in props
}

function parseArgs(block: ToolCallViewProps['block']): AutoReviewToolData {
  try {
    const value: unknown = JSON.parse('kind' in block ? block.call?.argsRaw ?? '{}' : block.argsRaw)
    if (typeof value === 'object' && value !== null) return value as AutoReviewToolData
  } catch {}
  return { summary: '', toolName: 'unknown', targetKind: 'unknown', phase: 'completed' }
}

function resultText(block: ToolResultNode): string {
  return block.content.map(content => content.type === 'text' ? content.text : JSON.stringify(content)).join('\n').trim()
}

function splitResult(text: string): { status: string; rows: Array<readonly [string, string]> } {
  const lines = text.split('\n').filter(line => line.trim() !== '')
  const status = lines[0] ?? 'Completed'
  const rows = lines.slice(1).flatMap((line) => {
    const separator = line.indexOf(':')
    if (separator <= 0) return []
    return [[line.slice(0, separator), line.slice(separator + 1).trim()] as const]
  })
  return { status, rows }
}

function runningStatus(phase: string): string {
  return phase === 'awaiting-manual-approval' ? 'Awaiting approval' : 'Reviewing'
}

export function AutoReviewStateCard({ state }: { readonly state: AutoReviewViewState }): ReactElement {
  const [open, setOpen] = useState(false)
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
      {open ? <AutoReviewBody rows={detailRows(state)} /> : null}
    </section>
  )
}

export function AutoReviewCard(props: AutoReviewCardProps): ReactElement {
  const [open, setOpen] = useState(false)
  if (!isToolViewProps(props)) return <AutoReviewStateCard state={props.node.data} />

  const args = parseArgs(props.block)
  const settled = 'kind' in props.block
  const result = 'kind' in props.block ? splitResult(resultText(props.block)) : null
  const status = settled ? result?.status ?? 'Completed' : runningStatus(args.phase)
  const rows: Array<readonly [string, string]> = settled
    ? result?.rows ?? []
    : [
      ['Tool', args.toolName],
      ['Target', args.targetKind],
      ['Guardian', 'running'],
    ]
  const inspect = args.trajectoryEnabled === true ? props.inspect : undefined
  return (
    <section className="auto-review-card" data-auto-review-call-id={props.block.callId}>
      <button
        type="button"
        className="auto-review-disclosure"
        aria-expanded={open}
        aria-label={`${open ? 'Collapse' : 'Expand'} Guardian Review`}
        onClick={() => { setOpen(value => !value) }}
      >
        <span className="auto-review-disclosure-title">Guardian Review</span>
        <span className="auto-review-disclosure-summary">{args.summary}</span>
        <span className="auto-review-badge">{status}</span>
        <span className="auto-review-chevron" data-open={open} aria-hidden="true">⌄</span>
      </button>
      {open ? <AutoReviewBody rows={rows} inspect={inspect} /> : null}
    </section>
  )
}

function AutoReviewBody({ rows, inspect }: { readonly rows: Array<readonly [string, string]>; readonly inspect?: () => void }): ReactElement {
  return (
    <div className="auto-review-body">
      <dl className="auto-review-grid">
        {rows.flatMap(([label, value]) => [
          <dt key={`${label}-term`}>{label}</dt>,
          <dd key={`${label}-value`}>{value}</dd>,
        ])}
      </dl>
      {inspect === undefined ? null : <button type="button" className="auto-review-inspect" onClick={inspect}>Inspect</button>}
    </div>
  )
}

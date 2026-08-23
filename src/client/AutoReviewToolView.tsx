import { useState, type KeyboardEvent, type ReactElement } from 'react'
import { IconChevronDownOutline14, IconInspectOutline12, IconSparkle16, StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { ToolResultNode } from '@deepseek-ai/dsh-client-runtime/client'

export interface AutoReviewToolData {
  readonly summary: string
  readonly toolName: string
  readonly targetKind: string
  readonly phase: string
  readonly status?: string
  readonly guardian?: string
  readonly risk?: string
  readonly authorization?: string
  readonly manualApproval?: string
  readonly audit?: string
  readonly durationMs?: number
}

type ToolRowState = 'running' | 'ok' | 'error' | 'stopped'

function parseArgs(block: ToolCallViewProps['block']): AutoReviewToolData {
  try {
    const value: unknown = JSON.parse('kind' in block ? block.call?.argsRaw ?? '{}' : block.argsRaw)
    if (typeof value === 'object' && value !== null) return value as AutoReviewToolData
  } catch {}
  return { summary: '', toolName: 'unknown', targetKind: 'unknown', phase: 'completed' }
}

function statusFromArgs(args: AutoReviewToolData): string {
  return args.phase === 'awaiting-manual-approval' ? 'Awaiting approval' : 'Reviewing'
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

function leadingFor(state: ToolRowState): ReactElement {
  if (state === 'error') return <StateDot state="error" />
  if (state === 'stopped') return <StateDot state="warning" />
  return <IconSparkle16 size={14} />
}

export function AutoReviewToolView({ block, inspect }: ToolCallViewProps): ReactElement {
  const args = parseArgs(block)
  const settled = 'kind' in block
  const result = settled ? splitResult(resultText(block)) : null
  const state: ToolRowState = !settled ? 'running' : block.error?.code === 'interrupted' ? 'stopped' : block.isError ? 'error' : 'ok'
  const status = settled ? result?.status ?? 'Completed' : statusFromArgs(args)
  const [expanded, setExpanded] = useState(false)
  const open = expanded
  const toggle = (): void => { setExpanded(value => !value) }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    toggle()
  }
  const rows: Array<readonly [string, string]> = settled
    ? result?.rows ?? []
    : [
      ['Tool', args.toolName],
      ['Target', args.targetKind],
      ['Status', status],
      ['Guardian', 'running'],
    ]
  return (
    <div className="auto-review-tool">
      <div
        className="auto-review-tool-row"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={toggle}
        onKeyDown={onKeyDown}
      >
        <span className="auto-review-tool-leading">
          {open ? <IconChevronDownOutline14 /> : leadingFor(state)}
        </span>
        {state === 'running' ? <span className="auto-review-visually-hidden">{status}</span> : null}
        <span className="auto-review-tool-title">Guardian Review</span>
        <span className="auto-review-tool-separator" aria-hidden="true" />
        <span className="auto-review-tool-summary" data-state={state}>{status} · {args.summary}</span>
      </div>
      {open
        ? (
          <div className="auto-review-tool-body">
            <dl className="auto-review-grid">
              {rows.flatMap(([label, value]) => [
                <dt key={`${label}-term`}>{label}</dt>,
                <dd key={`${label}-value`}>{value}</dd>,
              ])}
            </dl>
            {inspect === undefined ? null : (
              <button type="button" className="auto-review-tool-inspect" onClick={inspect}>
                <IconInspectOutline12 />
                Inspect
              </button>
            )}
          </div>
          )
        : null}
    </div>
  )
}

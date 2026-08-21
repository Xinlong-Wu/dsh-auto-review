import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { classifyShellCommand, extractNetworkTargets, isWorkspacePath } from './shell-policy.js'
import type { NetworkTarget } from './shell-policy.js'
import type { AuditDetail, ResolvedConfig } from './config.js'
import { deepFreeze } from './freeze.js'

const SHELL_TOOLS = new Set(['bash', 'pwsh', 'powershell'])
const NETWORK_TOOLS = new Set(['web_search', 'web_fetch', 'fetch_url'])
const FILE_CHANGE_TOOLS = new Set(['write', 'edit', 'apply_patch', 'delete_file', 'move_file'])
const REVIEW_REASON_PREFIX = 'Auto Review required: '

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

export interface ReviewEnvironment {
  readonly cwd: string
  readonly workspaceRoot: string
}

export interface SessionLike {
  readonly id: string
  readonly header?: { readonly cwd?: string }
}

export interface ToolExecutionLike {
  readonly agent?: { readonly session: SessionLike }
  readonly callId: string
  readonly name: string
  readonly arguments: unknown
  readonly signal: AbortSignal
}

export interface FileSystemLike {
  resolve(path: string, options: { cwd?: string; signal: AbortSignal }): Promise<unknown>
  contains(root: unknown, target: unknown): boolean
}

export interface PlannedActionLike {
  readonly seq: number
  readonly arguments: unknown
}

export interface ApprovalRequestLike {
  readonly callId?: string
  readonly toolName: string
  readonly reason?: string
}

export interface SandboxPolicyLike {
  readonly mode: string
  readonly workspaceRoot: string
}

export interface ReviewTargetBase {
  readonly kind: string
  readonly sessionId: string
  readonly callId: string | null
  readonly toolName: string
  readonly cwd: string | null
  readonly workspaceRoot: string
  readonly argumentsBytes: number
  readonly argumentsSha256: string
  readonly arguments: unknown
  readonly summary: string
  readonly [key: string]: unknown
}

export type ReviewTarget = Readonly<ReviewTargetBase>

export interface AuditTargetSummary {
  readonly kind: string
  readonly toolName: string
  readonly summary: string
  readonly argumentsBytes: number
  readonly argumentsSha256: string
  readonly [key: string]: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value) as string
}

function argumentFacts(args: unknown): { argumentsBytes: number; argumentsSha256: string; arguments: unknown } {
  const serialized = stableJson(args)
  return {
    argumentsBytes: Buffer.byteLength(serialized, 'utf8'),
    argumentsSha256: createHash('sha256').update(serialized).digest('hex'),
    arguments: args,
  }
}

function baseTarget(kind: string, exec: ToolExecutionLike & { agent: { session: SessionLike } }, environment: ReviewEnvironment) {
  return {
    kind,
    sessionId: exec.agent.session.id,
    callId: exec.callId,
    toolName: exec.name,
    cwd: environment.cwd,
    workspaceRoot: environment.workspaceRoot,
    ...argumentFacts(exec.arguments),
  }
}

function stringField(args: unknown, names: readonly string[]): string | undefined {
  if (!isRecord(args)) return undefined
  for (const name of names) {
    const value = args[name]
    if (typeof value === 'string') return value
  }
  return undefined
}

export function targetReviewReason(target: ReviewTarget): string {
  const summary = target.summary.replace(/\s+/gu, ' ').trim().slice(0, 180)
  return `${REVIEW_REASON_PREFIX}${summary}`
}

export function isTargetReviewReason(reason: unknown): boolean {
  return typeof reason === 'string' && reason.startsWith(REVIEW_REASON_PREFIX)
}

async function backendContainsAll(
  fs: FileSystemLike | undefined,
  operands: readonly string[],
  environment: ReviewEnvironment,
  signal: AbortSignal,
): Promise<boolean> {
  if (fs === undefined || operands.length === 0) return true
  try {
    const root = await fs.resolve(environment.workspaceRoot, { signal })
    for (const operand of operands) {
      const target = await fs.resolve(operand, { cwd: environment.cwd, signal })
      if (!fs.contains(root, target)) return false
    }
    return true
  } catch {
    return false
  }
}

export async function classifyProactiveTarget(
  exec: ToolExecutionLike,
  environment: ReviewEnvironment,
  config: ResolvedConfig,
  fs?: FileSystemLike,
): Promise<ReviewTarget | undefined> {
  if (exec.agent === undefined) return undefined
  const activeExec = exec as ToolExecutionLike & { agent: { session: SessionLike } }
  const args = isRecord(exec.arguments) ? exec.arguments : {}
  if (typeof args.sandbox_permissions === 'string') return undefined

  if (SHELL_TOOLS.has(exec.name) && config.reviewShell) {
    const command = stringField(args, ['command', 'script'])
    if (command === undefined) return deepFreeze({
      ...baseTarget('shell-execution', activeExec, environment), shell: exec.name, command: null,
      classification: 'missing-command', networkTargets: [], summary: `${exec.name} command with unavailable command text`,
    })
    const classification = classifyShellCommand(command, environment)
    const canonicallyContained = classification.readonly
      ? await backendContainsAll(fs, classification.pathOperands ?? [], environment, exec.signal)
      : false
    if (classification.readonly && canonicallyContained) return undefined
    const reason = classification.readonly && !canonicallyContained ? 'filesystem-containment-unproven' : classification.reason
    return deepFreeze({
      ...baseTarget('shell-execution', activeExec, environment), shell: exec.name, command, classification: reason,
      networkTargets: classification.network ?? extractNetworkTargets([command]),
      summary: `${exec.name} command requires review (${reason})`,
    })
  }

  if (exec.name.startsWith('mcp__') && config.reviewMcp) {
    return deepFreeze({
      ...baseTarget('mcp-tool-call', activeExec, environment), publicToolName: exec.name, summary: `MCP tool call ${exec.name}`,
    })
  }

  if (NETWORK_TOOLS.has(exec.name) && config.reviewNetwork) {
    const networkTargets = extractNetworkTargets(exec.arguments)
    return deepFreeze({
      ...baseTarget('network-access', activeExec, environment), networkTargets, readOnly: true,
      summary: networkTargets.length === 0
        ? `network operation through ${exec.name}`
        : `network operation to ${networkTargets.map(item => `${item.protocol}://${item.host}:${item.port}`).join(', ')}`,
    })
  }
  return undefined
}

export function createSandboxTarget(input: {
  session: SessionLike
  request: ApprovalRequestLike
  plannedAction: PlannedActionLike
  parsedArguments: Record<string, unknown>
  policy: SandboxPolicyLike
  sandboxTarget: string
}): ReviewTarget {
  const { session, request, plannedAction, parsedArguments, policy, sandboxTarget } = input
  const command = stringField(parsedArguments, ['command', 'script'])
  const filePath = stringField(parsedArguments, ['file_path', 'path', 'target'])
  let kind = 'sandbox-escalation'
  if (SHELL_TOOLS.has(request.toolName)) kind = 'shell-execution'
  else if (FILE_CHANGE_TOOLS.has(request.toolName)) kind = 'file-change'
  return deepFreeze({
    kind, sessionId: session.id, callId: request.callId ?? null, toolName: request.toolName,
    cwd: session.header?.cwd ?? null, workspaceRoot: policy.workspaceRoot, ...argumentFacts(parsedArguments),
    requestedMode: sandboxTarget, effectiveMode: policy.mode, justification: parsedArguments.justification,
    ...(command === undefined ? {} : {
      shell: request.toolName, command, classification: 'sandbox-escalation', networkTargets: extractNetworkTargets([command]),
    }),
    ...(filePath === undefined ? {} : {
      operation: request.toolName, filePath,
      location: isWorkspacePath(filePath, session.header?.cwd ?? policy.workspaceRoot, policy.workspaceRoot) ? 'workspace' : 'outside-workspace',
    }),
    summary: `${request.toolName} requests sandbox ${policy.mode} -> ${sandboxTarget}`,
    plannedSeq: plannedAction.seq,
  })
}

export function createExtensionTarget(input: {
  session: SessionLike
  request: ApprovalRequestLike
  plannedAction?: PlannedActionLike
  policy: SandboxPolicyLike
}): ReviewTarget {
  const { session, request, plannedAction, policy } = input
  const parsed = plannedAction?.arguments ?? null
  return deepFreeze({
    kind: 'extension-permission', sessionId: session.id, callId: request.callId ?? null,
    toolName: request.toolName, cwd: session.header?.cwd ?? null, workspaceRoot: policy.workspaceRoot,
    ...argumentFacts(parsed), reason: request.reason ?? null, hasExactCall: plannedAction !== undefined,
    summary: `extension permission for ${request.toolName}`,
  })
}

export function auditTarget(target: ReviewTarget, detail: AuditDetail): AuditTargetSummary {
  const common: AuditTargetSummary = {
    kind: target.kind, toolName: target.toolName, summary: target.summary,
    argumentsBytes: target.argumentsBytes, argumentsSha256: target.argumentsSha256,
  }
  if (detail === 'full') return deepFreeze({ ...common, full: target })
  if (target.kind === 'network-access') return deepFreeze({ ...common, networkTargets: target.networkTargets as readonly NetworkTarget[] })
  if (target.kind === 'mcp-tool-call') return deepFreeze({ ...common, publicToolName: target.publicToolName })
  if (target.kind === 'file-change') return deepFreeze({ ...common, operation: target.operation, location: target.location })
  if (target.kind === 'shell-execution') return deepFreeze({ ...common, classification: target.classification, networkTargets: target.networkTargets ?? [] })
  return deepFreeze(common)
}

import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { classifyShellCommand, extractNetworkTargets, isWorkspacePath } from './shell-policy.js'
import { deepFreeze } from './freeze.js'

const SHELL_TOOLS = new Set(['bash', 'pwsh', 'powershell'])
const NETWORK_TOOLS = new Set(['web_search', 'web_fetch', 'fetch_url'])
const FILE_CHANGE_TOOLS = new Set(['write', 'edit', 'apply_patch', 'delete_file', 'move_file'])
const TOKEN_PREFIX = 'auto-review-target:'

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function argumentFacts(args) {
  const serialized = stableJson(args)
  return {
    argumentsBytes: Buffer.byteLength(serialized, 'utf8'),
    argumentsSha256: createHash('sha256').update(serialized).digest('hex'),
    arguments: args,
  }
}

function baseTarget(kind, exec, environment) {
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

function stringField(args, names) {
  if (typeof args !== 'object' || args === null) return undefined
  for (const name of names) {
    const value = args[name]
    if (typeof value === 'string') return value
  }
  return undefined
}

export function targetTokenReason(token) {
  return `${TOKEN_PREFIX}${token}`
}

export function tokenFromReason(reason) {
  return typeof reason === 'string' && reason.startsWith(TOKEN_PREFIX)
    ? reason.slice(TOKEN_PREFIX.length)
    : undefined
}

async function backendContainsAll(fs, operands, environment, signal) {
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

export async function classifyProactiveTarget(exec, environment, config, fs) {
  if (exec.agent === undefined) return undefined
  const args = typeof exec.arguments === 'object' && exec.arguments !== null ? exec.arguments : {}
  if (typeof args.sandbox_permissions === 'string') return undefined

  if (SHELL_TOOLS.has(exec.name) && config.reviewShell) {
    const command = stringField(args, ['command', 'script'])
    if (command === undefined) return deepFreeze({
      ...baseTarget('shell-execution', exec, environment),
      shell: exec.name,
      command: null,
      classification: 'missing-command',
      networkTargets: [],
      summary: `${exec.name} command with unavailable command text`,
    })
    const classification = classifyShellCommand(command, environment)
    const canonicallyContained = classification.readonly
      ? await backendContainsAll(fs, classification.pathOperands ?? [], environment, exec.signal)
      : false
    if (classification.readonly && canonicallyContained) return undefined
    const reason = classification.readonly && !canonicallyContained ? 'filesystem-containment-unproven' : classification.reason
    return deepFreeze({
      ...baseTarget('shell-execution', exec, environment),
      shell: exec.name,
      command,
      classification: reason,
      networkTargets: classification.network ?? extractNetworkTargets([command]),
      summary: `${exec.name} command requires review (${reason})`,
    })
  }

  if (exec.name.startsWith('mcp__') && config.reviewMcp) {
    return deepFreeze({
      ...baseTarget('mcp-tool-call', exec, environment),
      publicToolName: exec.name,
      summary: `MCP tool call ${exec.name}`,
    })
  }

  if (NETWORK_TOOLS.has(exec.name) && config.reviewNetwork) {
    const networkTargets = extractNetworkTargets(exec.arguments)
    return deepFreeze({
      ...baseTarget('network-access', exec, environment),
      networkTargets,
      readOnly: true,
      summary: networkTargets.length === 0
        ? `network operation through ${exec.name}`
        : `network operation to ${networkTargets.map(item => `${item.protocol}://${item.host}:${item.port}`).join(', ')}`,
    })
  }

  return undefined
}

export function createSandboxTarget({ session, request, plannedAction, parsedArguments, policy, sandboxTarget }) {
  const command = stringField(parsedArguments, ['command', 'script'])
  const filePath = stringField(parsedArguments, ['file_path', 'path', 'target'])
  let kind = 'sandbox-escalation'
  if (SHELL_TOOLS.has(request.toolName)) kind = 'shell-execution'
  else if (FILE_CHANGE_TOOLS.has(request.toolName)) kind = 'file-change'
  const facts = argumentFacts(parsedArguments)
  return deepFreeze({
    kind,
    sessionId: session.id,
    callId: request.callId,
    toolName: request.toolName,
    cwd: session.header?.cwd ?? null,
    workspaceRoot: policy.workspaceRoot,
    ...facts,
    requestedMode: sandboxTarget,
    effectiveMode: policy.mode,
    justification: parsedArguments.justification,
    ...(command === undefined ? {} : {
      shell: request.toolName,
      command,
      classification: 'sandbox-escalation',
      networkTargets: extractNetworkTargets([command]),
    }),
    ...(filePath === undefined ? {} : {
      operation: request.toolName,
      filePath,
      location: isWorkspacePath(filePath, session.header?.cwd ?? policy.workspaceRoot, policy.workspaceRoot) ? 'workspace' : 'outside-workspace',
    }),
    summary: `${request.toolName} requests sandbox ${policy.mode} -> ${sandboxTarget}`,
    plannedSeq: plannedAction.seq,
  })
}

export function createExtensionTarget({ session, request, plannedAction, policy }) {
  const parsed = plannedAction?.arguments ?? null
  const facts = argumentFacts(parsed)
  return deepFreeze({
    kind: 'extension-permission',
    sessionId: session.id,
    callId: request.callId ?? null,
    toolName: request.toolName,
    cwd: session.header?.cwd ?? null,
    workspaceRoot: policy.workspaceRoot,
    ...facts,
    reason: request.reason ?? null,
    hasExactCall: plannedAction !== undefined,
    summary: `extension permission for ${request.toolName}`,
  })
}

export function auditTarget(target, detail) {
  const common = {
    kind: target.kind,
    toolName: target.toolName,
    summary: target.summary,
    argumentsBytes: target.argumentsBytes,
    argumentsSha256: target.argumentsSha256,
  }
  if (detail === 'full') return deepFreeze({ ...common, full: target })
  if (target.kind === 'network-access') return deepFreeze({ ...common, networkTargets: target.networkTargets })
  if (target.kind === 'mcp-tool-call') return deepFreeze({ ...common, publicToolName: target.publicToolName })
  if (target.kind === 'file-change') return deepFreeze({ ...common, operation: target.operation, location: target.location })
  if (target.kind === 'shell-execution') return deepFreeze({ ...common, classification: target.classification, networkTargets: target.networkTargets ?? [] })
  return deepFreeze(common)
}

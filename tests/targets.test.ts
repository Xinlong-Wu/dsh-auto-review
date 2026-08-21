import { test } from 'vitest'
import assert from 'node:assert/strict'
import { classifyShellCommand, extractNetworkTargets } from '../src/shell-policy.js'
import { classifyProactiveTarget, auditTarget } from '../src/targets.js'
import { resolveConfig } from '../src/config.js'

const environment = { cwd: '/workspace/project', workspaceRoot: '/workspace' }
const agent = { session: { id: 's', header: { cwd: environment.cwd }, events: [] } }
function exec(name, args) {
  return { agent, callId: `c-${name}`, rootCallId: `c-${name}`, name, arguments: args, signal: new AbortController().signal }
}

const fs = {
  async resolve(candidate, options = {}) {
    const base = options.cwd ?? '/'
    const normalized = candidate.startsWith('/') ? candidate : `${base}/${candidate}`
    return { path: normalized.replace(/\/\.\//g, '/') }
  },
  contains(parent, child) { return child.path === parent.path || child.path.startsWith(`${parent.path}/`) },
}

test('strict Shell classifier exempts simple workspace reads only', () => {
  assert.equal(classifyShellCommand('cat README.md', environment).readonly, true)
  assert.equal(classifyShellCommand('cat /etc/passwd', environment).readonly, false)
  assert.equal(classifyShellCommand('cat README.md | head', environment).readonly, false)
  assert.equal(classifyShellCommand('node script.js', environment).readonly, false)
  assert.equal(classifyShellCommand('git status', environment).readonly, true)
  assert.equal(classifyShellCommand('git reset --hard', environment).readonly, false)
  assert.equal(classifyShellCommand('/workspace/cat README.md', environment).readonly, false)
  assert.equal(classifyShellCommand('rg pattern .', environment).readonly, false)
  assert.equal(classifyShellCommand('tail -f app.log', environment).readonly, false)
  assert.equal(classifyShellCommand('grep --file=/etc/passwd value README.md', environment).readonly, false)
  assert.equal(classifyShellCommand('grep --regexp=value /etc/passwd', environment).readonly, false)
  assert.equal(classifyShellCommand('grep -e value /etc/passwd', environment).readonly, false)
  assert.equal(classifyShellCommand('git diff --no-ext-diff --ext-diff', environment).readonly, false)
  assert.equal(classifyShellCommand('git show --textconv HEAD:file', environment).readonly, false)
})

test('proactive classifier skips proven read-only Shell and sandbox retries', async () => {
  const config = resolveConfig({})
  assert.equal(await classifyProactiveTarget(exec('bash', { command: 'cat README.md' }), environment, config, fs), undefined)
  assert.equal(await classifyProactiveTarget(exec('bash', {
    command: 'curl https://example.com', sandbox_permissions: 'danger-full-access', justification: 'network',
  }), environment, config, fs), undefined)
})

test('proactive classifier structures unsafe Shell, Web, and MCP targets', async () => {
  const config = resolveConfig({})
  const shell = await classifyProactiveTarget(exec('bash', { command: 'curl https://example.com:8443/docs' }), environment, config, fs)
  assert.equal(shell.kind, 'shell-execution')
  assert.equal(shell.networkTargets[0].host, 'example.com')
  assert.equal(shell.networkTargets[0].port, 8443)

  const web = await classifyProactiveTarget(exec('web_fetch', { url: 'https://docs.example.com/a?secret=x' }), environment, config, fs)
  assert.equal(web.kind, 'network-access')
  assert.equal(web.networkTargets[0].protocol, 'https')

  const mcp = await classifyProactiveTarget(exec('mcp__server__admin_reset', { force: true }), environment, config, fs)
  assert.equal(mcp.kind, 'mcp-tool-call')
  assert.match(mcp.summary, /MCP tool call/)
})

test('network extraction is bounded to normalized URL targets', () => {
  const targets = extractNetworkTargets({ url: 'https://user:pass@example.com:9443/a', other: 'not a URL' })
  assert.equal(targets.length, 1)
  assert.equal(targets[0].host, 'example.com')
  assert.equal(targets[0].port, 9443)
  assert.equal(targets[0].hasUserInfo, true)
  assert.doesNotMatch(JSON.stringify(targets), /user|pass|\/a/)
})

test('summary audit target omits exact arguments while full mode includes them', async () => {
  const target = await classifyProactiveTarget(exec('mcp__server__secret', { token: 'SECRET' }), environment, resolveConfig({}), fs)
  const summary = auditTarget(target, 'summary')
  assert.doesNotMatch(JSON.stringify(summary), /SECRET/)
  const full = auditTarget(target, 'full')
  assert.match(JSON.stringify(full), /SECRET/)

  const first = await classifyProactiveTarget(exec('mcp__stable', { a: 1, b: 2 }), environment, resolveConfig({}), fs)
  const second = await classifyProactiveTarget(exec('mcp__stable', { b: 2, a: 1 }), environment, resolveConfig({}), fs)
  assert.equal(first.argumentsSha256, second.argumentsSha256)
})

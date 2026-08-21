import path from 'node:path'

const CONTROL = new Set(['|', '&', ';', '<', '>', '(', ')', '{', '}', '\n', '\r'])
const NETWORK_COMMANDS = new Set(['curl', 'wget', 'ssh', 'scp', 'sftp', 'nc', 'ncat', 'netcat', 'telnet', 'ftp'])
const INTERPRETERS = new Set(['node', 'python', 'python3', 'ruby', 'perl', 'php', 'deno', 'bun', 'sh', 'bash', 'zsh', 'fish', 'pwsh', 'powershell'])
const FILE_READERS = new Set(['ls', 'stat', 'cat', 'head', 'tail', 'wc', 'grep'])
const SAFE_GIT = new Set(['status', 'log', 'show', 'rev-parse'])

type ReaderName = 'ls' | 'stat' | 'cat' | 'head' | 'tail' | 'wc' | 'grep'

export interface NetworkTarget {
  readonly host: string
  readonly protocol: string
  readonly port: number
  readonly hasUserInfo: boolean
  readonly hasQuery: boolean
}

export interface ShellClassification {
  readonly readonly: boolean
  readonly reason: string
  readonly pathOperands?: readonly string[]
  readonly network?: readonly NetworkTarget[]
}

function tokenizeSimple(command: unknown): string[] | undefined {
  if (typeof command !== 'string' || command.trim() === '') return undefined
  const tokens: string[] = []
  let token = ''
  let quote: string | undefined
  let escaped = false
  for (const char of command.trim()) {
    if (escaped) {
      token += char
      escaped = false
      continue
    }
    if (char === '\\' && quote !== "'") {
      escaped = true
      continue
    }
    if (quote !== undefined) {
      if (char === quote) quote = undefined
      else token += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (CONTROL.has(char) || char === '`' || char === '$') return undefined
    if (/\s/u.test(char)) {
      if (token !== '') {
        tokens.push(token)
        token = ''
      }
      continue
    }
    token += char
  }
  if (escaped || quote !== undefined) return undefined
  if (token !== '') tokens.push(token)
  return tokens.length === 0 ? undefined : tokens
}

function commandName(token: string): string {
  return path.basename(token).toLowerCase()
}

function pathInsideWorkspace(candidate: string, cwd: string, workspaceRoot: string): boolean {
  if (candidate === '-' || candidate === '') return true
  if (candidate.includes('\0')) return false
  const resolved = path.resolve(cwd, candidate)
  const relative = path.relative(path.resolve(workspaceRoot), resolved)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

function grepOperands(args: readonly string[]): string[] {
  const operands: string[] = []
  let patternProvided = false
  let positionalPatternSeen = false
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '-e' || arg === '--regexp') {
      patternProvided = true
      index += 1
      continue
    }
    if ((arg.startsWith('-e') && arg !== '-e') || arg.startsWith('--regexp=')) {
      patternProvided = true
      continue
    }
    if (arg.startsWith('-')) continue
    if (!patternProvided && !positionalPatternSeen) {
      positionalPatternSeen = true
      continue
    }
    operands.push(arg)
  }
  return operands
}

function operandCandidates(name: string, args: readonly string[]): string[] {
  if (name === 'head' || name === 'tail') {
    return args.filter((arg, index) => {
      if (arg.startsWith('-')) return false
      const previous = args[index - 1]
      return previous !== '-n' && previous !== '-c' && previous !== '--lines' && previous !== '--bytes'
    })
  }
  if (name === 'grep') return grepOperands(args)
  if (name === 'stat') {
    return args.filter((arg, index) => {
      if (arg.startsWith('-')) return false
      return !['-c', '--format', '--printf'].includes(args[index - 1])
    })
  }
  return args.filter(arg => !arg.startsWith('-'))
}

function safeGit(args: readonly string[]): boolean {
  const subcommand = args.find(arg => !arg.startsWith('-'))
  if (subcommand === undefined) return false
  if (args.some(arg => arg === '-c' || arg === '-p' || arg === '--paginate' || arg === '--ext-diff' || arg === '--textconv'
    || arg === '--use-mailmap' || arg === '--mailmap' || arg.startsWith('--output=') || arg.startsWith('--git-dir=')
    || arg.startsWith('--work-tree=') || arg.startsWith('--namespace=') || arg.startsWith('--exec-path') || arg.startsWith('--config-env='))) return false
  if (SAFE_GIT.has(subcommand)) return true
  if (subcommand === 'diff') return args.includes('--no-ext-diff')
  if (subcommand === 'branch') {
    return args.includes('--list') && !args.some(arg => [
      '-d', '-D', '-m', '-M', '-c', '-C', '--delete', '--move', '--copy', '--edit-description', '--set-upstream-to', '--unset-upstream',
    ].includes(arg))
  }
  return false
}

function safeReaderOptions(name: ReaderName, args: readonly string[]): boolean {
  const compact = ({
    ls: 'aAlh1dF',
    stat: 'Lft',
    cat: 'AbEnstTuv',
    head: 'qv',
    tail: 'qv',
    wc: 'clmwL',
    grep: 'nHhivwxFEGPsqclLoa',
  } satisfies Record<ReaderName, string>)[name]
  const long = ({
    ls: new Set(['--all', '--almost-all', '--human-readable', '--directory', '--classify', '--color=auto', '--color=never']),
    stat: new Set(['--dereference', '--file-system', '--terse']),
    cat: new Set(['--show-all', '--number-nonblank', '--show-ends', '--number', '--squeeze-blank', '--show-tabs', '--show-nonprinting']),
    head: new Set(['--quiet', '--silent', '--verbose']),
    tail: new Set(['--quiet', '--silent', '--verbose']),
    wc: new Set(['--bytes', '--chars', '--lines', '--max-line-length', '--words']),
    grep: new Set(['--line-number', '--with-filename', '--no-filename', '--ignore-case', '--invert-match', '--word-regexp', '--line-regexp', '--fixed-strings', '--extended-regexp', '--basic-regexp', '--perl-regexp', '--no-messages', '--quiet', '--silent', '--count', '--files-with-matches', '--files-without-match', '--only-matching', '--text', '--binary-files=without-match', '--color=never']),
  } satisfies Record<ReaderName, ReadonlySet<string>>)[name]
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--') break
    if (!arg.startsWith('-') || arg === '-') continue
    if ((name === 'head' || name === 'tail') && ['-n', '-c', '--lines', '--bytes'].includes(arg)) {
      index += 1
      if (index >= args.length) return false
      continue
    }
    if ((name === 'head' || name === 'tail') && (/^-[nc]?\d+$/u.test(arg) || arg.startsWith('--lines=') || arg.startsWith('--bytes='))) continue
    if (name === 'stat' && ['-c', '--format', '--printf'].includes(arg)) {
      index += 1
      if (index >= args.length) return false
      continue
    }
    if (name === 'stat' && (arg.startsWith('--format=') || arg.startsWith('--printf='))) continue
    if (name === 'grep' && (arg === '-e' || arg === '--regexp')) {
      index += 1
      if (index >= args.length) return false
      continue
    }
    if (name === 'grep' && ((arg.startsWith('-e') && arg !== '-e') || arg.startsWith('--regexp='))) continue
    if (arg.startsWith('--')) {
      if (!long.has(arg)) return false
      continue
    }
    if (!arg.slice(1).split('').every(flag => compact.includes(flag))) return false
  }
  return true
}

export function classifyShellCommand(command: unknown, { cwd, workspaceRoot }: { cwd: string; workspaceRoot: string }): ShellClassification {
  const tokens = tokenizeSimple(command)
  if (tokens === undefined) return Object.freeze({ readonly: false, reason: 'complex-or-unparseable-shell' })
  const executable = tokens[0] as string
  const name = commandName(executable)
  const normalizedExecutable = executable.replaceAll('\\', '/')
  if (normalizedExecutable.includes('/')
    && normalizedExecutable !== `/bin/${name}`
    && normalizedExecutable !== `/usr/bin/${name}`) {
    return Object.freeze({ readonly: false, reason: 'untrusted-executable-path' })
  }
  const args = tokens.slice(1)
  if (NETWORK_COMMANDS.has(name)) {
    return Object.freeze({ readonly: false, reason: 'network-command', network: extractNetworkTargets([command]) })
  }
  if (INTERPRETERS.has(name)) return Object.freeze({ readonly: false, reason: 'general-purpose-interpreter' })
  if (name === 'pwd') {
    return Object.freeze({ readonly: args.every(arg => arg === '-L' || arg === '-P'), reason: 'pwd', pathOperands: [] })
  }
  if (name === 'git') {
    return Object.freeze({ readonly: pathInsideWorkspace('.', cwd, workspaceRoot) && safeGit(args), reason: 'git-readonly-policy', pathOperands: ['.'] })
  }
  if (!FILE_READERS.has(name)) return Object.freeze({ readonly: false, reason: 'command-not-readonly-allowlisted' })
  if (!safeReaderOptions(name as ReaderName, args)) return Object.freeze({ readonly: false, reason: 'reader-option-not-readonly-allowlisted' })
  const operands = operandCandidates(name, args)
  const readonly = operands.every(candidate => pathInsideWorkspace(candidate, cwd, workspaceRoot))
  return Object.freeze({ readonly, reason: readonly ? 'workspace-readonly-command' : 'path-outside-workspace', pathOperands: operands })
}

function collectStrings(value: unknown, output: string[], depth = 0): void {
  if (depth > 5 || output.length >= 100) return
  if (typeof value === 'string') {
    output.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, output, depth + 1)
    return
  }
  if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) collectStrings(item, output, depth + 1)
  }
}

export function extractNetworkTargets(input: unknown): readonly NetworkTarget[] {
  const strings: string[] = []
  collectStrings(input, strings)
  const targets: NetworkTarget[] = []
  const seen = new Set<string>()
  const urlPattern = /\bhttps?:\/\/[^\s"'<>]+/giu
  for (const text of strings) {
    for (const matched of text.matchAll(urlPattern)) {
      try {
        const url = new URL(matched[0])
        const target = {
          host: url.hostname,
          protocol: url.protocol.slice(0, -1),
          port: url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port),
          hasUserInfo: url.username !== '' || url.password !== '',
          hasQuery: url.search !== '',
        }
        const key = `${target.protocol}:${target.host}:${target.port}`
        if (!seen.has(key)) {
          seen.add(key)
          targets.push(Object.freeze(target))
        }
      } catch {
        // A malformed URL-like token is evidence for review but not a normalized target.
      }
    }
  }
  return Object.freeze(targets)
}

export function isWorkspacePath(candidate: unknown, cwd: string, workspaceRoot: string): boolean {
  return typeof candidate === 'string' && pathInsideWorkspace(candidate, cwd, workspaceRoot)
}

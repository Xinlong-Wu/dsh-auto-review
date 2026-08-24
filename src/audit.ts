import { constants } from 'node:fs'
import { lstat, mkdir, open, rename, rm, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import path from 'node:path'
import { Buffer } from 'node:buffer'

const NOFOLLOW = constants.O_NOFOLLOW ?? 0
const READ_NOFOLLOW = constants.O_RDONLY | NOFOLLOW
const READ_WRITE_NOFOLLOW = constants.O_RDWR | NOFOLLOW
const APPEND_CREATE_NOFOLLOW = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | NOFOLLOW
const CREATE_EXCLUSIVE_NOFOLLOW = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW

export interface AuditConfig {
  auditEnabled: boolean
  auditPath?: string
  auditMaxBytes: number
  maxAuditRecordBytes: number
}

export interface AuditFinalRecord {
  schemaVersion: 1
  type: 'auto-review/final'
  [key: string]: unknown
}

export type AuditAppendResult = Readonly<
  | { persisted: false; disabled: true; path: null }
  | { persisted: true; disabled: false; path: string }
>

export interface AuditWriter {
  append(record: AuditFinalRecord, config: AuditConfig): Promise<AuditAppendResult>
  latest(sessionId: string, config: AuditConfig): Promise<AuditFinalRecord | undefined>
  drain(): Promise<void>
  dispose(): Promise<void>
}

interface AuditLogger {
  error?: (message: string) => void
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}

function isFinalRecord(value: unknown): value is AuditFinalRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && 'schemaVersion' in value && value.schemaVersion === 1
    && 'type' in value && value.type === 'auto-review/final'
}

function defaultAuditPath(): string {
  const root = process.env.DSH_HOME?.trim() || path.join(homedir(), '.dsh')
  return path.resolve(root, 'audit', 'auto-review.jsonl')
}

export function resolveAuditPath(config: Pick<AuditConfig, 'auditPath'>): string {
  return path.resolve(config.auditPath ?? defaultAuditPath())
}

function parseLine(buffer: Uint8Array, subject: string): AuditFinalRecord {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/\r$/u, '')
  } catch {
    throw new Error(`auto-review: ${subject} is not valid UTF-8`)
  }
  if (text === '') throw new Error(`auto-review: ${subject} is an empty audit line`)
  let record: unknown
  try {
    record = JSON.parse(text) as unknown
  } catch {
    throw new Error(`auto-review: ${subject} is not valid JSON`)
  }
  if (!isFinalRecord(record)) {
    throw new Error(`auto-review: ${subject} does not use the supported final-record schema`)
  }
  return record
}

async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function preparePath(filePath: string): Promise<void> {
  const directory = path.dirname(filePath)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const directoryInfo = await lstat(directory)
  if (!directoryInfo.isDirectory()) throw new Error('auto-review: audit parent must be a directory')
  if ((directoryInfo.mode & 0o022) !== 0) throw new Error('auto-review: audit parent must not be group/world writable')
  try {
    const info = await lstat(filePath)
    if (info.isSymbolicLink()) throw new Error('auto-review: audit path must not be a symbolic link')
    if (!info.isFile()) throw new Error('auto-review: audit path must be a regular file')
  } catch (error: unknown) {
    if (!isNodeError(error) || error.code !== 'ENOENT') throw error
  }
}

async function validateAndRepair(filePath: string, maxRecordBytes: number): Promise<void> {
  let handle
  try {
    handle = await open(filePath, READ_WRITE_NOFOLLOW)
  } catch (error: unknown) {
    if (isNodeError(error) && error.code === 'ENOENT') return
    throw error
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error('auto-review: audit descriptor must reference a regular file')
    await handle.chmod(0o600)
    const size = info.size
    if (size === 0) return
    let position = 0
    let pending = Buffer.alloc(0)
    let lineNumber = 0
    while (position < size) {
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, size - position))
      const read = await handle.read(chunk, 0, chunk.length, position)
      if (read.bytesRead === 0) throw new Error('auto-review: audit file changed while being validated')
      position += read.bytesRead
      pending = Buffer.concat([pending, chunk.subarray(0, read.bytesRead)])
      let lf: number
      while ((lf = pending.indexOf(0x0a)) >= 0) {
        const line = pending.subarray(0, lf)
        lineNumber += 1
        if (line.length + 1 > maxRecordBytes) {
          throw new Error(`auto-review: audit line ${lineNumber} exceeds maxAuditRecordBytes`)
        }
        parseLine(line, `audit line ${lineNumber}`)
        pending = pending.subarray(lf + 1)
      }
      if (pending.length + 1 > maxRecordBytes) {
        throw new Error('auto-review: final audit line exceeds maxAuditRecordBytes without a line boundary')
      }
    }
    if (pending.length === 0) return

    const lineStart = size - pending.length
    let complete = true
    try {
      parseLine(pending, `audit line ${lineNumber + 1}`)
    } catch {
      complete = false
    }
    if (complete) {
      await handle.write('\n', size)
      await handle.sync()
      return
    }

    const corruptPath = `${filePath}.corrupt-${Date.now()}-${randomUUID()}`
    const corrupt = await open(corruptPath, CREATE_EXCLUSIVE_NOFOLLOW, 0o600)
    try {
      const written = await corrupt.write(pending)
      if (written.bytesWritten !== pending.length) throw new Error('auto-review: partial corrupt-tail preservation write')
      await corrupt.sync()
    } finally {
      await corrupt.close()
    }
    await handle.truncate(lineStart)
    await handle.sync()
    await syncDirectory(path.dirname(filePath))
  } finally {
    await handle.close()
  }
}

async function rotateIfNeeded(filePath: string, incomingBytes: number, maxBytes: number): Promise<boolean> {
  let current = 0
  try {
    current = (await stat(filePath)).size
  } catch (error: unknown) {
    if (!isNodeError(error) || error.code !== 'ENOENT') throw error
  }
  if (current + incomingBytes <= maxBytes) return false
  const backup = `${filePath}.1`
  await rm(backup, { force: true })
  try {
    await rename(filePath, backup)
  } catch (error: unknown) {
    if (!isNodeError(error) || error.code !== 'ENOENT') throw error
  }
  return true
}

async function latestInFile(filePath: string, sessionId: string, config: AuditConfig): Promise<AuditFinalRecord | undefined> {
  let handle
  try {
    handle = await open(filePath, READ_NOFOLLOW)
  } catch (error: unknown) {
    if (isNodeError(error) && error.code === 'ENOENT') return undefined
    throw error
  }
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error('auto-review: audit descriptor must reference a regular file')
    if (info.size > config.auditMaxBytes) throw new Error(`auto-review: audit file exceeds auditMaxBytes ${config.auditMaxBytes}`)
    const contents = await handle.readFile()
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(contents)
    } catch {
      throw new Error('auto-review: audit file is not valid UTF-8')
    }
    const lines = text.split('\n')
    if (lines.at(-1) === '') lines.pop()
    const records = lines.map((textLine, index) => {
      const line = Buffer.from(textLine, 'utf8')
      if (line.length + 1 > config.maxAuditRecordBytes) {
        throw new Error(`auto-review: audit line ${index + 1} exceeds maxAuditRecordBytes`)
      }
      return parseLine(line, `audit line ${index + 1}`)
    })
    return records.reverse().find(record => record.sessionId === sessionId)
  } finally {
    await handle.close()
  }
}

export function createAuditWriter({ logger }: { logger?: AuditLogger } = {}): AuditWriter {
  let queue: Promise<void> = Promise.resolve()
  const prepared = new Set<string>()
  let disposed = false
  let poisoned: AggregateError | undefined

  async function latestNow(sessionId: string, config: AuditConfig): Promise<AuditFinalRecord | undefined> {
    if (!config.auditEnabled) return undefined
    if (sessionId.trim() === '') throw new Error('auto-review: audit latest sessionId is invalid')
    const filePath = resolveAuditPath(config)
    await preparePath(filePath)
    if (!prepared.has(filePath)) {
      await validateAndRepair(filePath, config.maxAuditRecordBytes)
      prepared.add(filePath)
    }
    return await latestInFile(filePath, sessionId, config)
      ?? await latestInFile(`${filePath}.1`, sessionId, config)
  }

  async function appendNow(record: AuditFinalRecord, config: AuditConfig): Promise<AuditAppendResult> {
    if (!config.auditEnabled) return Object.freeze({ persisted: false, disabled: true, path: null })
    const line = `${JSON.stringify(record)}\n`
    const bytes = Buffer.byteLength(line, 'utf8')
    if (bytes > config.maxAuditRecordBytes) {
      throw new Error(`auto-review: audit record is ${bytes} bytes, above maxAuditRecordBytes ${config.maxAuditRecordBytes}`)
    }
    const filePath = resolveAuditPath(config)
    await preparePath(filePath)
    if (!prepared.has(filePath)) {
      await validateAndRepair(filePath, config.maxAuditRecordBytes)
      prepared.add(filePath)
    }
    const rotated = await rotateIfNeeded(filePath, bytes, config.auditMaxBytes)
    if (rotated) prepared.add(filePath)
    const handle = await open(filePath, APPEND_CREATE_NOFOLLOW, 0o600)
    await handle.chmod(0o600)
    const descriptorInfo = await handle.stat()
    if (!descriptorInfo.isFile()) {
      await handle.close()
      throw new Error('auto-review: audit descriptor must reference a regular file')
    }
    const before = descriptorInfo.size
    let writeError: unknown
    try {
      const written = await handle.write(line)
      if (written.bytesWritten !== bytes) throw new Error(`auto-review: partial audit write ${written.bytesWritten}/${bytes}`)
      await handle.sync()
    } catch (error: unknown) {
      writeError = error
    } finally {
      await handle.close()
    }
    if (writeError !== undefined) {
      try {
        const rollback = await open(filePath, READ_WRITE_NOFOLLOW)
        try {
          await rollback.truncate(before)
          await rollback.sync()
        } finally {
          await rollback.close()
        }
      } catch (rollbackError: unknown) {
        throw new AggregateError([writeError, rollbackError], 'auto-review: audit append and rollback both failed')
      }
      throw writeError
    }
    if (before === 0 || rotated) await syncDirectory(path.dirname(filePath))
    return Object.freeze({ persisted: true, disabled: false, path: filePath })
  }

  return {
    append(record, config) {
      if (disposed) return Promise.reject(new Error('auto-review: audit writer is disposed'))
      if (poisoned !== undefined) return Promise.reject(poisoned)
      const operation = queue.then(() => appendNow(record, config)).catch((error: unknown) => {
        if (error instanceof AggregateError) poisoned = error
        throw error
      })
      queue = operation.then(
        () => undefined,
        (error: unknown) => {
          logger?.error?.(`auto-review audit write failed: ${error instanceof Error ? error.message : String(error)}`)
        },
      )
      return operation
    },
    latest(sessionId, config) {
      if (disposed) return Promise.reject(new Error('auto-review: audit writer is disposed'))
      if (poisoned !== undefined) return Promise.reject(poisoned)
      const operation = queue.then(() => latestNow(sessionId, config))
      queue = operation.then(
        () => undefined,
        (error: unknown) => {
          logger?.error?.(`auto-review audit read failed: ${error instanceof Error ? error.message : String(error)}`)
        },
      )
      return operation
    },
    async drain() {
      await queue
      if (poisoned !== undefined) throw poisoned
    },
    async dispose() {
      disposed = true
      await queue
      if (poisoned !== undefined) throw poisoned
    },
  }
}

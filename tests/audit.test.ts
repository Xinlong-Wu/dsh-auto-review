import { test } from 'vitest'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createAuditWriter } from '../src/audit.js'
import { resolveConfig } from '../src/config.js'

async function fixture(overrides = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh-auto-review-audit-'))
  const filename = path.join(dir, 'audit.jsonl')
  const config = resolveConfig({ auditPath: filename, ...overrides })
  return { dir, filename, config }
}

function record(id, extra = {}) {
  return { schemaVersion: 1, type: 'auto-review/final', reviewId: id, finalOutcome: 'rejected', ...extra }
}

test('audit writer appends one complete JSON object per review', async () => {
  const value = await fixture()
  const writer = createAuditWriter()
  await Promise.all([
    writer.append(record('a'), value.config),
    writer.append(record('b'), value.config),
  ])
  await writer.dispose()
  const lines = (await readFile(value.filename, 'utf8')).trimEnd().split('\n').map(JSON.parse)
  assert.deepEqual(lines.map(item => item.reviewId), ['a', 'b'])
  assert.equal((await stat(value.filename)).mode & 0o777, 0o600)
})

test('audit writer returns the latest persisted record for one session after queued writes', async () => {
  const value = await fixture()
  const writer = createAuditWriter()
  const first = writer.append(record('a', { sessionId: 's1', completedAt: 1 }), value.config)
  const other = writer.append(record('b', { sessionId: 's2', completedAt: 2 }), value.config)
  const latest = writer.append(record('c', { sessionId: 's1', completedAt: 3 }), value.config)
  assert.equal((await writer.latest('s1', value.config))?.reviewId, 'c')
  await Promise.all([first, other, latest])
  await writer.dispose()
})

test('audit latest falls back to the rotation backup when current has no session record', async () => {
  const value = await fixture()
  await writeFile(`${value.filename}.1`, `${JSON.stringify(record('old', { sessionId: 's1' }))}\n`, { mode: 0o600 })
  await writeFile(value.filename, `${JSON.stringify(record('new', { sessionId: 's2' }))}\n`, { mode: 0o600 })
  const writer = createAuditWriter()
  assert.equal((await writer.latest('s1', value.config))?.reviewId, 'old')
  assert.equal((await writer.latest('missing', value.config)), undefined)
  await writer.dispose()
})

test('audit writer salvages a complete final record missing only newline', async () => {
  const value = await fixture()
  await writeFile(value.filename, JSON.stringify(record('old')), { mode: 0o600 })
  const writer = createAuditWriter()
  await writer.append(record('new'), value.config)
  await writer.dispose()
  const lines = (await readFile(value.filename, 'utf8')).trimEnd().split('\n').map(JSON.parse)
  assert.deepEqual(lines.map(item => item.reviewId), ['old', 'new'])
})

test('audit writer isolates and truncates an incomplete trailing record', async () => {
  const value = await fixture()
  await writeFile(value.filename, `${JSON.stringify(record('old'))}\n{"reviewId":"broken`, { mode: 0o600 })
  const writer = createAuditWriter()
  await writer.append(record('new'), value.config)
  await writer.dispose()
  const lines = (await readFile(value.filename, 'utf8')).trimEnd().split('\n').map(JSON.parse)
  assert.deepEqual(lines.map(item => item.reviewId), ['old', 'new'])
  assert.ok((await readdir(value.dir)).some(name => name.includes('.corrupt-')))
})

test('audit writer fails closed on malformed complete or interior records', async () => {
  const value = await fixture()
  await writeFile(value.filename, `${JSON.stringify(record('old'))}\n{"schemaVersion":1,"type":"wrong"}\n`, { mode: 0o600 })
  const writer = createAuditWriter()
  await assert.rejects(writer.append(record('new'), value.config), /audit line 2/)
  await writer.dispose()
  assert.doesNotMatch(await readFile(value.filename, 'utf8'), /"reviewId":"new"/)
})

test('audit writer rotates before exceeding configured bytes', async () => {
  const value = await fixture({ auditMaxBytes: 65536, maxAuditRecordBytes: 65536 })
  const large = record('old', { padding: 'x'.repeat(60000) })
  await writeFile(value.filename, `${JSON.stringify(large)}\n`, { mode: 0o600 })
  const writer = createAuditWriter()
  await writer.append(record('new', { padding: 'y'.repeat(7000) }), value.config)
  await writer.dispose()
  assert.ok((await readdir(value.dir)).includes('audit.jsonl.1'))
  const current = JSON.parse((await readFile(value.filename, 'utf8')).trim())
  assert.equal(current.reviewId, 'new')
})

test('audit writer rejects a symbolic-link current path', async () => {
  const value = await fixture()
  const target = path.join(value.dir, 'target.jsonl')
  await writeFile(target, '', { mode: 0o600 })
  await symlink(target, value.filename)
  const writer = createAuditWriter()
  await assert.rejects(writer.append(record('a'), value.config), /symbolic link/)
  await writer.dispose()
})

test('audit latest rejects a symbolic-link rotation backup', async () => {
  const value = await fixture()
  const target = path.join(value.dir, 'target.jsonl')
  await writeFile(target, `${JSON.stringify(record('old', { sessionId: 's1' }))}\n`, { mode: 0o600 })
  await writeFile(value.filename, `${JSON.stringify(record('new', { sessionId: 's2' }))}\n`, { mode: 0o600 })
  await symlink(target, `${value.filename}.1`)
  const writer = createAuditWriter()
  await assert.rejects(writer.latest('s1', value.config), /symbolic link|ELOOP/)
  await writer.dispose()
})

test('disabled audit performs no filesystem write', async () => {
  const value = await fixture({ auditEnabled: false })
  const writer = createAuditWriter()
  const result = await writer.append(record('a'), value.config)
  assert.equal(await writer.latest('s1', value.config), undefined)
  await writer.dispose()
  assert.equal(result.disabled, true)
  assert.equal((await readdir(value.dir)).length, 0)
})

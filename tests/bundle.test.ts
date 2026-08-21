import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))

test('bundle keeps existing presets and adds read-only auto-review', () => {
  for (const preset of ['read-only:', 'auto-review:', 'workspace-write:', 'danger-full-access:']) {
    assert.match(patch, new RegExp(`\\n\\s+${preset.replace('-', '\\-')}`))
  }
  assert.match(patch, /auto-review:\n\s+sandbox: read-only\n\s+approval: ask/)
  assert.match(patch, /danger-full-access:\n\s+sandbox: danger-full-access\n\s+approval: never/)
  assert.doesNotMatch(patch, /defaultPreset/)
})

test('bundle inserts the Host row and publishes a Web client entry', () => {
  assert.match(patch, /id: auto-review\n\s+name: dsh-auto-review/)
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.deepEqual(manifest.exports['./client'], {
    types: './lib/types/client/index.d.ts',
    default: './lib/client.js',
  })
  assert.ok(manifest.files.includes('README.md'))
  assert.ok(manifest.files.includes('README.en.md'))
})

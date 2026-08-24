import { test } from 'vitest'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const ciWorkflow = await readFile(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8')
const publishWorkflow = await readFile(new URL('../.github/workflows/publish.yml', import.meta.url), 'utf8')

test('bundle keeps existing presets and adds read-only auto-review', () => {
  for (const preset of ['read-only:', 'auto-review:', 'workspace-write:', 'danger-full-access:']) {
    assert.match(patch, new RegExp(`\\n\\s+${preset.replace('-', '\\-')}`))
  }
  assert.match(patch, /auto-review:\n\s+sandbox: read-only\n\s+approval: ask/)
  assert.match(patch, /danger-full-access:\n\s+sandbox: danger-full-access\n\s+approval: never/)
  assert.doesNotMatch(patch, /defaultPreset/)
})

test('bundle inserts the Host row and publishes a Web client entry', () => {
  assert.equal(manifest.name, 'dsh-auto-review-plugin')
  assert.deepEqual(manifest.publishConfig, {
    access: 'public',
    tag: 'latest',
    registry: 'https://registry.npmjs.org/',
  })
  assert.match(patch, /id: auto-review\n\s+name: dsh-auto-review-plugin/)
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.deepEqual(manifest.exports['./client'], {
    types: './lib/types/client/index.d.ts',
    default: './lib/client.js',
  })
  assert.deepEqual(manifest.exports['./typert'], {
    types: './lib/typert.host.d.ts',
    default: './lib/typert.host.js',
  })
  assert.deepEqual(manifest.exports['./remote'], {
    types: './lib/typert.remote-client.d.ts',
    default: './lib/typert.remote-client.js',
  })
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-api-remotes'))
  assert.ok(manifest.files.includes('README.md'))
  assert.ok(manifest.files.includes('README.en.md'))
})

test('GitHub Actions verifies branches and publishes stable tags with TOKEN', () => {
  assert.match(ciWorkflow, /pull_request:/)
  assert.match(ciWorkflow, /push:/)
  assert.match(ciWorkflow, /- main/)
  assert.match(ciWorkflow, /pnpm verify/)
  assert.match(ciWorkflow, /pnpm coverage/)
  assert.match(publishWorkflow, /tags:\n\s+- 'v\*\.\*\.\*'/)
  assert.match(publishWorkflow, /secrets\.TOKEN/)
  assert.match(publishWorkflow, /npm publish --access public --tag latest/)
  assert.match(publishWorkflow, /Tag version \$tag does not match package\.json version \$version/)
})

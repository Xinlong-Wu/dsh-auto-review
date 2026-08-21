import { execFileSync } from 'node:child_process'

const tracked = execFileSync('git', ['ls-files', '*.js', '*.mjs', '*.cjs'], { encoding: 'utf8' }).trim()
if (tracked !== '') {
  console.error(`Tracked JavaScript files remain:\n${tracked}`)
  process.exitCode = 1
}

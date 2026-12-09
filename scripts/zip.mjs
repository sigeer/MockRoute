import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const target = path.join(root, `mockroute-${pkg.version}.zip`)

execFileSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-Command',
    `Compress-Archive -Path '${path.join(root, 'dist')}\\*' -DestinationPath '${target}' -Force`
  ],
  { stdio: 'inherit' }
)

console.log('已生成：' + target)

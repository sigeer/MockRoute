import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const target = path.join(root, `mockroute-${pkg.version}.zip`)

// 每次重新打包，避免 zip 更新已有压缩包时残留旧文件。
rmSync(target, { force: true })

if (process.platform === 'win32') {
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${path.join(root, 'dist')}\\*' -DestinationPath '${target}' -Force`
    ],
    { stdio: 'inherit' }
  )
} else {
  execFileSync('zip', ['-r', target, '.'], {
    cwd: path.join(root, 'dist'),
    stdio: 'inherit'
  })
}

console.log('已生成：' + target)

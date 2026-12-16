import { execFile } from 'node:child_process'
import { access, constants, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** DSH 在 WSL 下也会把 Windows 项目表示为挂载路径。WSL 自身的 UNC 共享仍用本地 shell。 */
export function projectKind(project) {
  if (!project || /^[/\\]{2}wsl(?:\$|\.localhost)[/\\]/iu.test(project)) return 'wsl'
  return /^(?:[a-z]:[/\\]|[/\\]{2}|\/mnt\/[a-z](?:\/|$))/iu.test(project) ? 'pwsh' : 'wsl'
}

async function directory(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return
  try {
    if ((await stat(path)).isDirectory()) {
      await access(path, constants.X_OK)
      return path
    }
  } catch { /* 项目已删除或在另一个执行环境时尝试 profile 的目录。 */ }
}

async function windowsHome() {
  const { stdout } = await run('/mnt/c/Windows/System32/cmd.exe', ['/d', '/u', '/c', 'set USERPROFILE'], {
    encoding: 'utf16le', cwd: '/mnt/c/Windows', timeout: 5000, windowsHide: true,
  })
  return /^USERPROFILE=([^\r\n]+)/imu.exec(stdout)?.[1]
}

async function asLocal(path) {
  if (!path) return
  if (path.startsWith('/')) return path
  if (path === '~' || path.startsWith('~/')) return join(homedir(), path.slice(1))
  if (/%USERPROFILE%/iu.test(path)) path = path.replace(/%USERPROFILE%/giu, await windowsHome())
  const { stdout } = await run('wslpath', ['-u', path], { timeout: 5000 })
  return stdout.trim()
}

/** WSL 互操作从 PTY 的 cwd 自动得到 Windows 盘符路径或 UNC 路径，避免拼接 shell 命令。 */
export async function startDirectory(project, configured, kind) {
  const preferred = await directory(await asLocal(project).catch(() => undefined))
  if (preferred) return preferred
  const fallback = await directory(await asLocal(configured).catch(() => undefined))
  if (fallback) return fallback
  if (kind === 'pwsh') {
    const home = await directory(await asLocal('%USERPROFILE%').catch(() => undefined))
    if (home) return home
  }
  return homedir()
}

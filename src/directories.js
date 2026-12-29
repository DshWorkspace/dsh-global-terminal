import { execFile } from 'node:child_process'
import { access, constants, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, normalize, posix, win32 } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

const wslShare = /^[/\\]{2}wsl(?:\$|\.localhost)[/\\]([^/\\]+)/iu

/** 保留目录原有大小写和 Linux 文件名中的反斜杠。根目录没有末级名称时显示根路径。 */
export function directoryName(cwd) {
  const path = cwd.startsWith('/') ? posix : win32
  return path.basename(cwd) || cwd
}

/** DSH 在 WSL 下也会把 Windows 项目表示为挂载路径。WSL 自身的 UNC 共享仍用本地 shell。 */
export function projectKind(project) {
  if (!project || wslShare.test(project)) return 'wsl'
  return /^(?:[a-z]:[/\\]|[/\\]{2}|\/mnt\/[a-z](?:\/|$))/iu.test(project) ? 'pwsh' : 'wsl'
}

/** systemd 启动时可能缺少发行版环境变量，只在宿主启动时查询一次。 */
export async function wslDistribution() {
  if (process.env.WSL_DISTRO_NAME) return process.env.WSL_DISTRO_NAME
  const result = await run('wslpath', ['-w', '/'], { timeout: 5000 }).catch(() => undefined)
  return wslShare.exec(result?.stdout)?.[1]
}

/** 只用于比较，不改写显示和启动目录，也不把终端输出传给外部程序。 */
export function projectPath(path, distro) {
  if (!path) return
  const share = wslShare.exec(path)
  if (share && share[1].toLowerCase() === distro?.toLowerCase()) {
    path = path.slice(share[0].length).replaceAll('\\', '/') || '/'
  } else if (/^[/\\]{2}/u.test(path)) {
    return '/' + normalize(path.replaceAll('\\', '/')).toLowerCase().replace(/\/$/u, '')
  } else if (/^[a-z]:[/\\]/iu.test(path)) {
    path = '/mnt/' + path[0] + path.slice(2).replaceAll('\\', '/')
  }
  const local = normalize(path).replace(/\/$/u, '') || '/'
  return projectKind(local) === 'pwsh' ? local.toLowerCase() : local
}

/** 未命中返回空值，是否新建由调用方决定。保留原标签不等于匹配成功，不能据此建立会话关联。 */
export function projectTab(tabs, project, id, distro) {
  const current = tabs.find(tab => tab.id === id) ?? tabs[0]
  const fallback = current && { id: current.id, fallback: true }
  if (!project) return fallback
  const root = projectPath(project, distro)
  const prefix = root === '/' ? root : root + '/'
  const matches = tabs.filter(tab => {
    if (tab.state !== 'running' || !tab.cwd) return false
    const path = projectPath(tab.cwd, distro)
    return path === root || path.startsWith(prefix)
  })
  if (!matches.length) return
  for (const activity of ['idle', 'unknown']) {
    if (current.activity === activity && matches.includes(current)) return { id: current.id }
    const candidate = matches.find(tab => tab.activity === activity)
    if (candidate) return { id: candidate.id }
  }
  return fallback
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
  // 指定目录的新建操作不能把已失效的路径静默替换为用户目录。
  if (kind === 'directory' && (typeof project !== 'string' || !isAbsolute(project) && !win32.isAbsolute(project))) {
    throw new Error('请指定绝对目录路径')
  }
  const preferred = await directory(await asLocal(project).catch(() => undefined))
  if (preferred) return preferred
  if (kind === 'directory') throw new Error('无法进入指定目录，请检查路径和访问权限')
  const fallback = await directory(await asLocal(configured).catch(() => undefined))
  if (fallback) return fallback
  if (kind === 'pwsh') {
    const home = await directory(await asLocal('%USERPROFILE%').catch(() => undefined))
    if (home) return home
  }
  return homedir()
}

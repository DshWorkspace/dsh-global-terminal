import { resolveShell } from '@deepseek-ai/dsh-api-terminal-controller/src/shells.ts'
import { BrowserTerminal } from '@deepseek-ai/dsh-api-terminal-controller/src/terminal.ts'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { limits } from './protocol.js'
import { startDirectory } from './directories.js'

const scripts = fileURLToPath(new URL('./shell/', import.meta.url))

/** 仅为本次启动加载命令标题钩子，不改用户的 profile，也不读取终端键盘输入。 */
async function commandHooks(shell) {
  const env = {}
  const argv = [shell.path, ...shell.args]
  switch (basename(shell.path).toLowerCase()) {
    case 'pwsh.exe':
    case 'pwsh':
      argv.push('-NoExit', '-Command', await readFile(join(scripts, 'pwsh.ps1'), 'utf8'))
      break
    case 'zsh':
      env.DGT_ZDOTDIR = process.env.ZDOTDIR ?? ''
      env.ZDOTDIR = scripts
      break
    case 'bash':
      argv.splice(1, 0, '--rcfile', join(scripts, 'bashrc'))
      break
    case 'fish':
      argv.push('-C', await readFile(join(scripts, 'fish.fish'), 'utf8'))
      break
  }
  return { argv, env }
}

/** 只接受已知的终端类型，浏览器无法指定程序和启动参数。 */
export async function launch(subprocess, kind, profile, project, signal) {
  let shell
  if (kind === 'pwsh') {
    // systemd 启动的 DSH 通常没有继承 Windows PATH。
    const path = await subprocess.resolveExecutable('pwsh.exe', undefined, signal).catch(error => {
      if (error.code !== 'SUBPROCESS_EXECUTABLE_NOT_FOUND') throw error
      return '/mnt/c/Program Files/PowerShell/7/pwsh.exe'
    })
    shell = await resolveShell(subprocess, { path, name: profile.name, args: ['-NoLogo'] }, signal)
  } else if (kind === 'wsl') shell = await resolveShell(subprocess, undefined, signal)
  else throw new Error('无法识别终端类型')
  const cwd = await startDirectory(project, profile.directory, kind)
  const info = {
    id: randomUUID(), title: profile.name, shell, cwd, cols: 100, rows: 24,
    origin: 'user', control: 'user', state: 'running', exitCode: null,
  }
  const handle = await subprocess.spawnTerminal({
    ...await commandHooks(shell), cwd, cols: info.cols, rows: info.rows,
    terminalType: 'xterm-256color', graceMs: 1500, signal,
  })
  try {
    signal.throwIfAborted()
    // 复用 DSH 屏幕快照、回滚、输入归属和流量控制，不注册基于聊天会话的空闲回收。
    return new BrowserTerminal(handle, info, limits.scrollback, limits.maxBufferedBytes)
  } catch (error) {
    await handle.terminate()
    throw error
  }
}

import { resolveShell } from '@deepseek-ai/dsh-api-terminal-controller/src/shells.ts'
import { BrowserTerminal } from '@deepseek-ai/dsh-api-terminal-controller/src/terminal.ts'
import { randomUUID } from 'node:crypto'
import { limits } from './protocol.js'
import { startDirectory } from './directories.js'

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
    argv: [shell.path, ...shell.args], cwd, cols: info.cols, rows: info.rows,
    terminalType: 'xterm-256color', env: {}, graceMs: 1500, signal,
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

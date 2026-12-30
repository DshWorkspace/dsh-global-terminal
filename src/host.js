import { PassThrough } from 'node:stream'
import { assertBundlePlatform } from '@deepseek-ai/dsh-app-boot'
import z from '@deepseek-ai/schemastery'
import pkg from '../package.json' with { type: 'json' }
import { WebSocketServer, WebSocket } from 'ws'
import { createWindowsTerminalSettingsReader } from 'dsh-terminal-sync/windows-terminal'
import { launch } from './launch.js'
import { directoryName, projectKind, projectPath, projectTab, startDirectory, wslDistribution } from './directories.js'
import { profilesOf } from './profiles.js'
import { defaultKeys } from './keys.js'
import { limits, route } from './protocol.js'

// 作为组合包的一行时，DSH 只检查外层包。创建底栏、监听连接或启动进程前仍需验证宿主。
assertBundlePlatform(pkg.dsh.bundle.platforms, process.platform)

export const inject = ['webServer', 'subprocess']
export const Config = z.object({
  position: z.union(['top', 'bottom', 'left', 'right']).default('top').volatile(),
  ...Object.fromEntries(Object.entries(defaultKeys).map(([key, value]) => [key, z.string().default(value).volatile()])),
  settingsPath: z.string().default('').description('Windows Terminal settings.json 的 WSL 路径，留空自动查找').volatile(),
})

function send(socket, message) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
}

/** 每次切换标签创建新的附件。迟到的输入和输出只能属于发起时的附件。 */
function attach(socket, terminal, token) {
  const abort = new AbortController()
  const input = new PassThrough({ objectMode: true })
  const stop = () => {
    abort.abort()
    input.end()
  }
  const read = async () => {
    try {
      for await (const frame of terminal.attach(input, limits, abort.signal)) {
        if (abort.signal.aborted) break
        // 慢连接让 DSH 的有界输出队列承担背压，不向 WebSocket 无限追加数据。
        await new Promise((resolve, reject) => socket.send(JSON.stringify({ type: 'frame', token, frame }),
          error => error ? reject(error) : resolve()))
      }
    } catch (error) {
      if (!abort.signal.aborted) send(socket, { type: 'error', token, message: error.message })
    } finally { stop() }
  }
  void read()
  return { token, stop, write(command) {
    if (abort.signal.aborted) return
    if (input.writableLength >= 512) throw new Error('输入过快，请重新连接终端')
    input.write(command)
  } }
}

/** 终端归 DSH 宿主管理。断开连接仅释放显示和输入权，关闭标签或卸载插件才回收进程。 */
export function apply(ctx, config) {
  const server = new WebSocketServer({ noServer: true, maxPayload: limits.maxBufferedBytes })
  let terminals = new Map()
  const distro = wslDistribution()
  const opening = new Map()
  const lifetime = new AbortController()
  const pending = new Set()
  const read = createWindowsTerminalSettingsReader()
  let configuration
  let lastWarning
  let refreshing
  const broadcast = message => {
    for (const socket of server.clients) send(socket, message)
  }
  const roster = () => ({
    type: 'roster',
    tabs: [...terminals.values()].map(({ kind, cwd, activity, command, customTitle, terminal: { info } }) => {
      const directory = directoryName(cwd || info.cwd)
      return {
        kind, id: info.id, state: info.state, exitCode: info.exitCode, cols: info.cols, rows: info.rows, cwd, activity,
        title: customTitle || (info.state === 'running' && command) || directory,
        renameTitle: customTitle || directory,
      }
    }),
  })
  const changed = () => broadcast(roster())
  const preferences = () => {
    const { profiles, bindings, wordSeparator } = configuration
    const choices = Object.entries(profiles).map(([kind, { name, appearance }]) => ({ kind, name, appearance }))
    return { type: 'preferences', choices, bindings, wordSeparator, openDirectory: true, followSession: true }
  }
  async function refresh() {
    let next
    try {
      next = await profilesOf(await read(config.settingsPath.get()))
      lastWarning = undefined
    } catch (error) {
      if (error.message !== lastWarning) ctx.logger.warn('Windows Terminal: %s', error.message)
      lastWarning = error.message
      if (configuration) return
      next = await profilesOf()
    }
    if (JSON.stringify(configuration) === JSON.stringify(next)) return
    configuration = next
    broadcast(preferences())
  }
  const update = () => refreshing ??= refresh().finally(() => { refreshing = undefined })

  // 手动关闭也会触发退出通知。BrowserTerminal 合并并发的关闭请求，清理成功后只广播一次移除。
  async function close(terminal) {
    await terminal.close()
    if (terminals.delete(terminal.info.id)) changed()
  }

  async function create(requested, project) {
    const kind = requested === 'directory' ? projectKind(project) : requested
    if (!configuration || !Object.hasOwn(configuration.profiles, kind)) throw new Error('终端配置尚未就绪')
    const profile = configuration.profiles[kind]
    const cwd = await startDirectory(project, profile.directory, requested)
    const terminal = await launch(ctx.subprocess, kind, profile, cwd, lifetime.signal)
    if (lifetime.signal.aborted) return terminal.dispose()
    const entry = { kind, terminal, cwd: terminal.info.cwd, activity: 'unknown' }
    terminals.set(terminal.info.id, entry)
    // 复用打包进来的 BrowserTerminal 的常驻 xterm。未挂载的标签也会收到命令开始和结束事件。
    terminal.screen.onTitleChange(title => {
      const event = /^dgt:(idle|busy):(.*)$/su.exec(title)
      if (!event) return
      // 标题可以被用户覆盖。忙闲由 shell 的事件决定，命令文本缺失也能识别忙碌。
      const [, activity, value] = event
      const cwd = activity === 'idle' ? value : entry.cwd
      const command = activity === 'busy' ? value.trim() : ''
      if (activity === entry.activity && cwd === entry.cwd && command === entry.command) return
      entry.activity = activity
      entry.cwd = cwd
      entry.command = command
      changed()
    })
    terminal.setStateListener(() => {
      if (terminal.info.state !== 'exited') return changed()
      // 退出通知在最后一帧输出处理完后发出。清理失败时保留标签，允许再次关闭。
      void close(terminal).catch(error => {
        ctx.logger.warn('终端退出后清理失败：%s', error.message)
        changed()
      })
    })
    changed()
    return terminal.info.id
  }

  /** 展开时用宿主的最新目录和忙闲状态选择，多个窗口同时展开同一项目时共用一次启动。 */
  async function open({ kind, project, id }) {
    // 从目录菜单显式请求的新进程既不选择空闲标签，也不与并发的自动展开合并。
    if (kind === 'directory') return { id: await create(kind, project) }
    const distribution = await distro
    const key = projectPath(project, distribution)
    if (kind === 'auto') {
      const tab = projectTab(roster().tabs, project, id, distribution)
      if (tab) return tab
      if (opening.has(key)) return { id: await opening.get(key) }
      kind = projectKind(project)
    }
    const task = create(kind, project)
    opening.set(key, task)
    try { return { id: await task } } finally {
      if (opening.get(key) === task) opening.delete(key)
    }
  }

  function connect(socket, peer) {
    let current
    const disconnect = () => socket.terminate()
    peer.signal.addEventListener('abort', disconnect, { once: true })
    socket.on('error', disconnect)
    socket.once('close', () => {
      peer.signal.removeEventListener('abort', disconnect)
      current?.stop()
    })
    send(socket, roster())
    if (configuration) send(socket, preferences())
    void update()
    const handle = async raw => {
      const message = JSON.parse(raw.toString())
      switch (message.type) {
        case 'match':
        case 'new': {
          // 切换会话只查询现有标签，不能进入新建或等待其他窗口启动的流程。
          const { request } = message
          try {
            if (message.type === 'match') {
              const distribution = await distro
              const tab = projectTab(roster().tabs, message.project, message.id, distribution)
              send(socket, { type: 'matched', request, id: tab?.fallback ? undefined : tab?.id })
            } else {
              send(socket, { type: 'created', request, ...await open(message) })
            }
          } catch (error) {
            send(socket, { type: 'error', request, message: error.message })
          }
          return
        }
        case 'rename': {
          const entry = terminals.get(message.id)
          if (!entry) return
          entry.customTitle = message.title.trim().slice(0, 120)
          changed()
          return
        }
        case 'move': {
          const order = [...terminals]
          const from = order.findIndex(([id]) => id === message.id)
          const to = order.findIndex(([id]) => id === message.target)
          if (from < 0 || to < 0 || from === to) return
          order.splice(to, 0, ...order.splice(from, 1))
          terminals = new Map(order)
          changed()
          return
        }
        case 'close': {
          const entry = terminals.get(message.id)
          if (entry) await close(entry.terminal)
          return
        }
        case 'attach': {
          current?.stop()
          current = undefined
          if (message.id == null) return
          const entry = terminals.get(message.id)
          if (!entry) return send(socket, roster())
          current = attach(socket, entry.terminal, message.token)
          return
        }
        case 'input':
          if (current && current.token === message.token) current.write(message.command)
          return
        default: throw new Error('未知的终端操作')
      }
    }
    socket.on('message', raw => {
      const task = handle(raw).catch(error => send(socket, { type: 'error', message: error.message }))
      pending.add(task)
      void task.finally(() => pending.delete(task))
    })
  }

  ctx.effect(() => {
    const timer = setInterval(() => { if (server.clients.size) void update() }, 3000)
    const unregister = ctx.webServer.registerUpgrade({
      path: route, auth: 'required',
      handler(req, socket, head, peer) {
        // 与 DSH Inspector 一样仅面向本机所有者。来宾即使能查看聊天，也不能操作宿主终端。
        const origin = req.headers.origin
        if (peer?.principal.kind !== 'owner' || peer.signal.aborted || !origin
          || !['https://', 'http://'].some(prefix => origin === prefix + req.headers.host)) {
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
          return
        }
        server.handleUpgrade(req, socket, head, ws => connect(ws, peer))
      },
    })
    return async () => {
      unregister()
      clearInterval(timer)
      lifetime.abort()
      for (const socket of server.clients) socket.terminate()
      server.close()
      await Promise.allSettled([...pending])
      await Promise.all([...terminals.values()].map(({ terminal }) => terminal.dispose()))
      terminals.clear()
    }
  }, 'global-terminal: terminal sessions')
}

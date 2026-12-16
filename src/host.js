import { PassThrough } from 'node:stream'
import z from '@deepseek-ai/schemastery'
import { WebSocketServer, WebSocket } from 'ws'
import { createWindowsTerminalSettingsReader } from 'dsh-terminal-sync/windows-terminal'
import { launch } from './launch.js'
import { profilesOf } from './profiles.js'
import { limits, route } from './protocol.js'

export const inject = ['webServer', 'subprocess']
export const Config = z.object({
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
  const terminals = new Map()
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
    tabs: [...terminals.values()].map(({ kind, terminal: { info } }) => ({
      kind, id: info.id, title: info.title, state: info.state, exitCode: info.exitCode, cwd: info.cwd,
    })),
  })
  const changed = () => broadcast(roster())
  const preferences = () => {
    const { profiles, bindings } = configuration
    const choices = Object.entries(profiles).map(([kind, { name, appearance }]) => ({ kind, name, appearance }))
    return { type: 'preferences', choices, bindings }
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

  async function create(socket, message) {
    const { kind, project } = message
    if (!configuration || !Object.hasOwn(configuration.profiles, kind)) throw new Error('终端配置尚未就绪')
    const terminal = await launch(ctx.subprocess, kind, configuration.profiles[kind], project, lifetime.signal)
    if (lifetime.signal.aborted) return terminal.dispose()
    terminals.set(terminal.info.id, { kind, terminal })
    terminal.setStateListener(changed)
    changed()
    send(socket, { type: 'created', id: terminal.info.id })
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
        case 'new':
          return create(socket, message)
        case 'close': {
          const entry = terminals.get(message.id)
          if (!entry) return
          await entry.terminal.close()
          terminals.delete(message.id)
          changed()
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

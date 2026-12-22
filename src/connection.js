import { route } from './protocol.js'

/** 每个页面维护一个终端连接。连接中断只重订阅当前屏幕，从不重放按键或新建请求。 */
export function connect(receive) {
  let socket
  let retry
  let generation = 0
  let selected
  let sequence = 0
  let frameListener
  let disposed = false
  function send(message) {
    if (socket?.readyState !== WebSocket.OPEN) return false
    socket.send(JSON.stringify(message))
    return true
  }
  function attach() {
    sequence = 0
    send({ type: 'attach', id: selected, token: ++generation })
  }
  function start() {
    const url = new URL(route, location.href)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    socket = new WebSocket(url)
    socket.onopen = () => {
      receive({ type: 'connected' })
      if (selected) attach()
    }
    socket.onmessage = event => {
      if (disposed) return
      const message = JSON.parse(event.data)
      if (message.token != null && message.token !== generation) return
      if (message.type === 'frame') frameListener?.(message.frame)
      else receive(message)
    }
    socket.onclose = () => {
      if (disposed) return
      receive({ type: 'offline' })
      retry = setTimeout(start, 1800)
    }
  }
  start()
  return {
    send,
    attach,
    follow(id, listener) {
      selected = id
      frameListener = listener
      attach()
      return () => {
        selected = frameListener = undefined
        attach()
      }
    },
    input(command) {
      if (selected && send({ type: 'input', token: generation, command: { ...command, sequence: ++sequence } })) return sequence
    },
    dispose() {
      disposed = true
      clearTimeout(retry)
      socket.close()
    },
  }
}

const key = 'dsh-global-terminal.sessions'
const limit = 64

function load() {
  try {
    const entries = JSON.parse(sessionStorage.getItem(key) ?? '[]')
    return new Map(entries.slice(-limit))
  } catch { return new Map() }
}

/** 每个网页独立记住会话选中的终端。Map 的插入顺序就是使用顺序，淘汰关联不操作进程。 */
export function sessionTabs() {
  const recent = load()
  const pending = new Map()
  let running = new Set()
  let sequence = 0

  function save() {
    try { sessionStorage.setItem(key, JSON.stringify([...recent])) } catch { /* 禁用存储时仅在内存中跟随。 */ }
  }

  function remember(session, id) {
    if (session === undefined || !running.has(id)) return
    recent.delete(session)
    recent.set(session, id)
    if (recent.size > limit) recent.delete(recent.keys().next().value)
    save()
  }

  return {
    reconcile(tabs) {
      running = new Set(tabs.filter(tab => tab.state === 'running').map(tab => tab.id))
      const before = recent.size
      for (const [session, id] of recent) {
        if (!running.has(id)) recent.delete(session)
      }
      if (recent.size !== before) save()
    },
    restore(session) {
      const id = recent.get(session)
      if (!running.has(id)) return
      remember(session, id)
      return id
    },
    select(session, id) {
      sequence++
      pending.delete(session)
      remember(session, id)
    },
    // 切走或收起后，进行中的新建仍可关联到发起会话，但不得切换当前屏幕或聚焦。
    leave() { sequence++ },
    disconnect() { pending.clear() },
    request(session, send, message) {
      const request = sequence + 1
      if (!send({ ...message, request })) return false
      sequence = request
      pending.set(session, request)
      return true
    },
    // 同一会话只接受最后一次请求。手动选择会作废该会话尚未完成的请求。
    finish({ request, id, fallback }) {
      for (const [session, token] of pending) {
        if (token !== request) continue
        pending.delete(session)
        if (!fallback && id !== undefined) remember(session, id)
        return request === sequence
      }
      return false
    },
  }
}

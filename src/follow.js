const key = 'dsh-global-terminal.sessions'
const limit = 64

function load(getCwd) {
  try {
    const entries = JSON.parse(sessionStorage.getItem(key) ?? '[]')
    // 旧记录只有前两项，沿用原选择，以当前会话目录为起点。
    return new Map(entries.slice(-limit).map(([session, id, cwd]) =>
      [session, { id, cwd: cwd ?? getCwd(session) }]))
  } catch { return new Map() }
}

/** 每个网页独立记住会话选中的终端。Map 的插入顺序就是使用顺序，淘汰关联不操作进程。 */
export function sessionTabs(getCwd = () => undefined) {
  const recent = load(getCwd)
  const pending = new Map()
  let running = new Set()
  let sequence = 0

  function save() {
    const entries = Array.from(recent, ([session, { id, cwd }]) => [session, id, cwd])
    try { sessionStorage.setItem(key, JSON.stringify(entries)) } catch { /* 禁用存储时仅在内存中跟随。 */ }
  }

  // 比较的是会话的工作目录。用户在终端中 cd 或手动选择其他项目的标签都不影响关联。
  function moved(previous, current) {
    return previous && current && previous !== current
  }

  function remember(session, id, cwd = getCwd(session)) {
    if (session === undefined || !running.has(id)) return
    recent.delete(session)
    recent.set(session, { id, cwd })
    if (recent.size > limit) recent.delete(recent.keys().next().value)
    save()
  }

  return {
    reconcile(tabs) {
      running = new Set(tabs.filter(tab => tab.state === 'running').map(tab => tab.id))
      const before = recent.size
      for (const [session, { id }] of recent) {
        if (!running.has(id)) recent.delete(session)
      }
      if (recent.size !== before) save()
    },
    restore(session) {
      const saved = recent.get(session)
      if (!saved || !running.has(saved.id)) return
      const cwd = getCwd(session)
      if (moved(saved.cwd, cwd)) {
        recent.delete(session)
        save()
        return
      }
      remember(session, saved.id, cwd ?? saved.cwd)
      return saved.id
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
      pending.set(session, { request, cwd: getCwd(session) })
      return true
    },
    // 同一会话只接受最后一次请求。手动选择会作废该会话尚未完成的请求。
    finish({ request, id, fallback }) {
      for (const [session, sent] of pending) {
        if (sent.request !== request) continue
        pending.delete(session)
        const cwd = getCwd(session)
        if (moved(sent.cwd, cwd)) return false
        if (!fallback && id !== undefined) remember(session, id, cwd ?? sent.cwd)
        return request === sequence
      }
      return false
    },
  }
}

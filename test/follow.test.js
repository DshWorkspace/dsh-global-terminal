import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { sessionTabs } from '../src/follow.js'
import { sessionCwd } from '../src/project.js'

const tabs = [{ id: 'one', state: 'running' }, { id: 'two', state: 'running' }]

beforeEach(() => {
  const values = new Map()
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) },
  })
})

function reload(directory) {
  const follow = sessionTabs(directory)
  follow.reconcile(tabs)
  return follow
}

function request(follow, session, type = 'new') {
  let sent
  follow.request(session, message => { sent = message; return true }, { type })
  return sent.request
}

test('第 65 个会话只淘汰最久未使用的关联，刷新后仍按使用顺序淘汰', () => {
  const follow = reload()
  for (let i = 0; i < 64; i++) follow.select(String(i), 'one')
  assert.equal(follow.restore('0'), 'one')
  follow.select('64', 'two')
  assert.equal(follow.restore('1'), undefined)
  const refreshed = reload()
  refreshed.select('65', 'two')
  assert.equal(refreshed.restore('2'), undefined)
  assert.equal(refreshed.restore('0'), 'one')
  for (let i = 3; i <= 65; i++) assert.equal(refreshed.restore(String(i)), i < 64 ? 'one' : 'two')
})

test('终端退出或消失时清理全部相关会话，保留其他终端的关联', () => {
  const follow = reload()
  follow.select('A', 'one')
  follow.select('B', 'one')
  follow.select('C', 'two')
  follow.reconcile([{ id: 'one', state: 'exited' }, tabs[1]])
  const refreshed = reload()
  assert.equal(refreshed.restore('A'), undefined)
  assert.equal(refreshed.restore('B'), undefined)
  assert.equal(refreshed.restore('C'), 'two')
  refreshed.reconcile([])
  assert.equal(reload().restore('C'), undefined)
})

test('移动后旧绑定失效，不影响共用同一终端的会话和新目录下的手动选择', () => {
  const directories = { chat: '/a', other: '/a' }
  const directory = id => directories[id]
  const follow = reload(directory)
  follow.select('chat', 'one')
  follow.select('other', 'one')
  directories.chat = '/b'
  assert.equal(follow.restore('chat'), undefined)
  assert.equal(follow.restore('other'), 'one')
  follow.select('chat', 'one')
  assert.equal(reload(directory).restore('chat'), 'one')
  directories.chat = '/c'
  assert.equal(reload(directory).restore('chat'), undefined)
})

test('原生工作目录投影变化时淘汰旧关联和未完成的请求，刷新保留新目录下的手选', () => {
  const chat = { cwd: '/a' }
  const ctx = { sessions: { list: { getSnapshot: () => ({ byId: { chat } }) } } }
  const directory = id => sessionCwd(ctx, id)
  const follow = reload(directory)
  follow.select('chat', 'one')
  const pending = request(follow, 'chat')
  chat.projectionValues = { workingDirectory: '/b' }
  assert.equal(follow.finish({ request: pending, id: 'one' }), false)
  assert.equal(follow.restore('chat'), undefined)
  follow.select('chat', 'two')
  assert.equal(reload(directory).restore('chat'), 'two')
  chat.projectionValues = { workingDirectory: '/c' }
  assert.equal(reload(directory).restore('chat'), undefined)
})

test('旧版记录沿用已有选择，首次恢复前发生的后台移动也能识别', () => {
  sessionStorage.setItem('dsh-global-terminal.sessions', JSON.stringify([['chat', 'one'], ['other', 'two']]))
  const directories = { chat: '/a', other: '/a' }
  const directory = id => directories[id]
  const follow = reload(directory)
  directories.chat = '/b'
  assert.equal(follow.restore('chat'), undefined)
  assert.equal(follow.restore('other'), 'two')
  directories.chat = '/a'
  assert.equal(reload(directory).restore('chat'), undefined)
})

test('后台移动后，旧目录发起的新建或匹配结果不能恢复旧绑定', () => {
  let cwd = '/a'
  const follow = reload(() => cwd)
  const create = request(follow, 'chat')
  follow.leave()
  const match = request(follow, 'other', 'match')
  cwd = '/b'
  assert.equal(follow.finish({ request: create, id: 'one' }), false)
  assert.equal(follow.restore('chat'), undefined)
  assert.equal(follow.finish({ request: match, id: 'one' }), false)
  assert.equal(follow.restore('other'), undefined)
  assert.equal(follow.finish({ request: request(follow, 'chat', 'match'), id: 'two' }), true)
  assert.equal(follow.restore('chat'), 'two')
})

test('被动无匹配和主动展开时的回退均不关联，实际命中或再次选中才关联', () => {
  const follow = reload()
  follow.select('A', 'one')
  follow.finish({ request: request(follow, 'B', 'match') })
  assert.equal(follow.restore('B'), undefined)
  follow.finish({ request: request(follow, 'B'), id: 'one', fallback: true })
  assert.equal(follow.restore('B'), undefined)
  follow.select('B', 'one')
  assert.equal(follow.restore('B'), 'one')
  assert.equal(follow.finish({ request: request(follow, 'C', 'match'), id: 'one' }), true)
  assert.equal(follow.restore('C'), 'one')
})

test('迟到的新建结果只关联发起会话，导航、手选和更新的请求优先', () => {
  const follow = reload()
  const first = request(follow, 'A')
  follow.leave()
  assert.equal(follow.finish({ request: first, id: 'one' }), false)
  assert.equal(follow.restore('A'), 'one')
  const match = request(follow, 'B', 'match')
  follow.select('B', 'two')
  assert.equal(follow.finish({ request: match, id: 'one' }), false)
  assert.equal(follow.restore('B'), 'two')
  const older = request(follow, 'A')
  const newer = request(follow, 'A')
  assert.equal(follow.finish({ request: newer, id: 'two' }), true)
  assert.equal(follow.finish({ request: older, id: 'one' }), false)
  assert.equal(follow.restore('A'), 'two')
  const lost = request(follow, 'C')
  follow.disconnect()
  assert.equal(follow.finish({ request: lost, id: 'one' }), false)
  assert.equal(follow.restore('C'), undefined)
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { directoryName, projectTab } from '../src/directories.js'
import { currentProject, watchSession } from '../src/project.js'

test('区分首次恢复与后续切换，只跟随交接后的最终主视图，忽略重复和卸载后的通知', async () => {
  let notify
  const snapshot = { ids: ['A', 'B'], byId: {
    A: { retainedBy: {} }, B: { retainedBy: {} },
  } }
  const list = { getSnapshot: () => snapshot, subscribe(fn) { notify = fn; return () => { notify = undefined } } }
  const visited = []
  const stop = watchSession({ sessions: { list } }, (id, initial) => visited.push([id, initial]))
  snapshot.byId.A.retainedBy.mainView = 1
  notify()
  await Promise.resolve()
  snapshot.byId.A.retainedBy.mainView = 0
  notify()
  snapshot.byId.B.retainedBy.mainView = 1
  notify()
  await Promise.resolve()
  notify()
  await Promise.resolve()
  snapshot.byId.A.retainedBy.mainView = 1
  notify()
  stop()
  await Promise.resolve()
  assert.deepEqual(visited, [['A', true], ['B', false]])
  assert.equal(notify, undefined)
})

test('移动同一会话只在工作目录切换时跟随，归属单独更新不触发', async () => {
  let notify
  const current = { retainedBy: { mainView: 1 }, cwd: '/a', workspaceId: 'A' }
  const snapshot = { ids: ['chat'], byId: { chat: current } }
  const list = { getSnapshot: () => snapshot, subscribe(fn) { notify = fn; return () => {} } }
  const visits = []
  const stop = watchSession({ sessions: { list } }, (id, initial, directory) => visits.push([id, initial, directory]))
  async function update(patch) {
    snapshot.byId.chat = { ...snapshot.byId.chat, ...patch }
    notify()
    await Promise.resolve()
  }
  await update({ workspaceId: 'B' })
  assert.deepEqual(visits, [])
  // 目录切换和归属更新可能分两次到达，第一次通知时工作区仍指向旧项目。
  await update({ cwd: '/c' })
  await update({ workspaceId: 'C' })
  assert.deepEqual(visits, [['chat', false, '/c']])
  await update({ cwd: undefined })
  await update({ cwd: '/c' })
  assert.equal(visits.length, 1)
  // DSH 原生会话保留创建目录，后续只更新工作目录投影。
  await update({ projectionValues: { workingDirectory: '/d' } })
  await update({ projectionValues: { workingDirectory: '/d', title: 'changed' } })
  await update({ projectionValues: { workingDirectory: null } })
  assert.deepEqual(visits.slice(1), [['chat', false, '/d'], ['chat', false, '/c']])
  stop()
})

test('后台切换实际工作目录后，展开底栏按新目录匹配，不受原工作区和默认环境影响', () => {
  const current = { retainedBy: { mainView: 1 }, cwd: '/a', projectionValues: { workingDirectory: '/b' } }
  const workspace = { sessionIds: ['current'], path: '/a', defaultEnvironmentId: 'env' }
  const ctx = {
    sessions: { list: { getSnapshot: () => ({ ids: ['current'], byId: { current } }) } },
    workspaces: {
      list: { getSnapshot: () => ({ items: [workspace] }) },
      environments: { getSnapshot: () => [{ environmentId: 'env', resources: [{ path: '/a' }] }] },
    },
  }
  assert.equal(currentProject(ctx), '/b')
  workspace.sessionIds = []
  assert.equal(currentProject(ctx), '/b')
  current.projectionValues = {}
  assert.equal(currentProject(ctx), '/a')
})

test('展开时优先读取当前工作区最新的主目录，旧宿主和未分组会话保留原目录来源', () => {
  const session = { retainedBy: { mainView: 1 }, cwd: '/session' }
  const workspace = { sessionIds: ['current'], path: '/original' }
  const ctx = {
    sessions: { list: { getSnapshot: () => ({ ids: ['current'], byId: { current: session } }) } },
    workspaces: { list: { getSnapshot: () => ({ items: [workspace] }) } },
  }
  assert.equal(currentProject(ctx), '/original')
  workspace.defaultEnvironmentId = 'selected'
  const environments = [{ environmentId: 'other', resources: [{ kind: 'dir', path: '/other' }] }]
  ctx.workspaces.environments = { getSnapshot: () => environments }
  assert.equal(currentProject(ctx), '/original')
  environments.push({ environmentId: 'selected', resources: [
    { kind: 'dir', path: '/updated' }, { kind: 'dir', path: '/original' },
  ] })
  assert.equal(currentProject(ctx), '/updated')
  session.projectionValues = { workingDirectory: session.cwd }
  assert.equal(currentProject(ctx), '/updated')
  workspace.sessionIds = []
  assert.equal(currentProject(ctx), '/session')
  session.retainedBy.mainView = 0
  assert.equal(currentProject(ctx), undefined)
})

function tab(id, cwd, activity = 'idle') {
  return { id, cwd, activity, state: 'running' }
}

test('终端目录名保留大小写，兼容 WSL、Windows、UNC 和根路径', () => {
  assert.equal(directoryName('/mnt/c/Work/My App/'), 'My App')
  assert.equal(directoryName('/home/user/a\\b'), 'a\\b')
  assert.equal(directoryName('C:\\Work\\项目\\'), '项目')
  assert.equal(directoryName('\\\\wsl.localhost\\Arch\\home\\MyApp'), 'MyApp')
  assert.equal(directoryName('/'), '/')
  assert.equal(directoryName('D:\\'), 'D:\\')
})

test('优先空闲，同级保留当前标签，其余按标签顺序', () => {
  const unknown = tab(1, '/app', 'unknown')
  const first = tab(2, '/app/sub')
  const second = tab(3, '/app')
  const busy = tab(4, '/app', 'busy')
  const tabs = [unknown, first, second, busy]
  assert.deepEqual(projectTab(tabs, '/app', 1), { id: first.id })
  assert.deepEqual(projectTab(tabs, '/app', 3), { id: second.id })
  assert.deepEqual(projectTab(tabs, '/app/', 4), { id: first.id })
  assert.deepEqual(projectTab([busy, unknown], '/app', 4), { id: unknown.id })
})

test('全部忙时保留其他项目的选中项，无匹配才新建，无项目恢复选中项', () => {
  const selected = tab(1, '/app-test')
  const busy = tab(2, '/app', 'busy')
  assert.deepEqual(projectTab([busy, selected], '/app', 1), { id: selected.id, fallback: true })
  assert.deepEqual(projectTab([busy, selected], '/app', 2), { id: busy.id, fallback: true })
  assert.deepEqual(projectTab([busy, selected], undefined, 1), { id: selected.id, fallback: true })
  assert.equal(projectTab([selected, { ...busy, state: 'exited' }], '/app', 1), undefined)
  assert.equal(projectTab([], undefined), undefined)
})

test('匹配 Windows 盘符、挂载目录和本机 WSL 共享，按目录边界区分项目', () => {
  const windows = tab(1, 'C:\\Work\\项目\\src')
  const linux = tab(2, '\\\\wsl.localhost\\Arch\\home\\App\\子目录')
  const tabs = [windows, linux]
  assert.equal(projectTab(tabs, '/mnt/c/work/项目/', 2)?.id, windows.id)
  assert.equal(projectTab([tab(3, '/mnt/d/work')], 'D:/Work', 1)?.id, 3)
  assert.equal(projectTab(tabs, '/home/App', 1, 'Arch')?.id, linux.id)
  assert.equal(projectTab([tab(4, '/home/App')], '\\\\wsl$\\arch\\home\\App', 1, 'Arch')?.id, 4)
  for (const root of ['/home/app', '/home/Ap', '/mnt/c/work/项', '/mnt/c/work/项目/src2']) {
    assert.equal(projectTab(tabs, root, 1, 'Arch'), undefined)
  }
  assert.equal(projectTab(tabs, '/home/App', 1, 'Other'), undefined)
})

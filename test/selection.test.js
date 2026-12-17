import assert from 'node:assert/strict'
import { test } from 'node:test'
import { directoryName, projectTab } from '../src/directories.js'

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
  assert.equal(projectTab(tabs, '/app', 1), first)
  assert.equal(projectTab(tabs, '/app', 3), second)
  assert.equal(projectTab(tabs, '/app/', 4), first)
  assert.equal(projectTab([busy, unknown], '/app', 4), unknown)
})

test('全部忙时保留其他项目的选中项，无匹配才新建，无项目恢复选中项', () => {
  const selected = tab(1, '/app-test')
  const busy = tab(2, '/app', 'busy')
  assert.equal(projectTab([busy, selected], '/app', 1), selected)
  assert.equal(projectTab([busy, selected], undefined, 1), selected)
  assert.equal(projectTab([selected, { ...busy, state: 'exited' }], '/app', 1), undefined)
  assert.equal(projectTab([], undefined), undefined)
})

test('匹配 Windows 盘符、挂载目录和本机 WSL 共享，按目录边界区分项目', () => {
  const windows = tab(1, 'C:\\Work\\项目\\src')
  const linux = tab(2, '\\\\wsl.localhost\\Arch\\home\\App\\子目录')
  const tabs = [windows, linux]
  assert.equal(projectTab(tabs, '/mnt/c/work/项目/', 2), windows)
  assert.equal(projectTab([tab(3, '/mnt/d/work')], 'D:/Work', 1)?.id, 3)
  assert.equal(projectTab(tabs, '/home/App', 1, 'Arch'), linux)
  assert.equal(projectTab([tab(4, '/home/App')], '\\\\wsl$\\arch\\home\\App', 1, 'Arch')?.id, 4)
  for (const root of ['/home/app', '/home/Ap', '/mnt/c/work/项', '/mnt/c/work/项目/src2']) {
    assert.equal(projectTab(tabs, root, 1, 'Arch'), undefined)
  }
  assert.equal(projectTab(tabs, '/home/App', 1, 'Other'), undefined)
})

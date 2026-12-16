import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolve } from 'node:path'
import { homedir } from 'node:os'
import { startDirectory } from '../src/directories.js'
import { profilesOf } from '../src/profiles.js'
import { defaultKeys, matchKey, resolveKeys } from '../src/keys.js'

const pwsh = { name: 'PowerShell 7', guid: '{ps}', source: 'Windows.Terminal.PowershellCore' }
const wsl = { name: 'ArchWSL', guid: '{Arch}', source: 'Windows.Terminal.Wsl' }
const settings = {
  defaultProfile: '{ARCH}',
  profiles: { list: [{ hidden: true, name: 'hidden' }, pwsh, { name: 'admin', elevate: true }, wsl] },
  actions: [
    { id: 'first', command: { action: 'newTab', index: 0 } },
    { id: 'next', command: 'nextTab' },
  ],
  keybindings: [
    { keys: 'ctrl+t', id: 'first' },
    { keys: 'alt+right', id: 'next' },
    { keys: 'ctrl+tab', id: null },
    { keys: 'ctrl+shift+tab', id: null },
  ],
}
const source = settings => ({ settings, appearance: async id => ({ fontFamily: 'font ' + id }) })
const free = () => ({ conflicts: [] })

test('可见索引、默认 profile 和显式解绑共同决定新建和切换动作', async () => {
  const result = await profilesOf(source(settings))
  assert.deepEqual(result.bindings, { 'ctrl+t': 'pwsh', 'ctrl+shift+t': 'wsl', 'alt+right': 'nextTab' })
  assert.equal(result.profiles.wsl.appearance.fontFamily, 'font {Arch}')
  assert.equal(result.profiles.pwsh.appearance.fontFamily, 'font {ps}')
  const changed = await profilesOf(source({ ...settings, defaultProfile: pwsh.name, actions: [
    { keys: 'ctrl+shift+t', command: 'unbound' },
    { keys: 'alt+q', command: { action: 'newTab', profile: wsl.name } },
    { keys: 'alt+s', command: { action: 'newTab', index: 1 } },
    { keys: 'alt+d', command: { action: 'newTab', commandline: 'unknown' } },
  ] }))
  assert.deepEqual(changed.bindings, { 'alt+q': 'wsl' })
})

test('DSH 已占用键让行，只有面板展开时接收传到页面的 WT 新建键，备用键可以唤起面板', async () => {
  const result = await profilesOf(source(settings))
  const keys = resolveKeys(result, defaultKeys, ({ code }) => ({ conflicts: code === 'Digit2' ? ['occupied'] : [] }))
  assert.equal(matchKey({ altKey: true, code: 'Digit1' }, keys, false, false), 'pwsh')
  assert.equal(matchKey({ altKey: true, code: 'Digit2' }, keys, true, true), undefined)
  const wt = { ctrlKey: true, code: 'KeyT' }
  assert.equal(matchKey(wt, keys, false, false), undefined)
  assert.equal(matchKey(wt, keys, true, false), 'pwsh')
  assert.equal(matchKey({ ...wt, shiftKey: true }, keys, true, true), 'wsl')
  assert.equal(matchKey({ ...wt, isComposing: true }, keys, true, true), undefined)
  assert.equal(keys.notes.length, 3)
})

test('同步自定义按键，方向键只在终端聚焦时按同一顺序切换', () => {
  const keys = resolveKeys({ bindings: { 'ctrl+alt+q': 'pwsh', 'alt+q': 'prevTab' } }, defaultKeys, free)
  assert.equal(matchKey({ ctrlKey: true, altKey: true, code: 'KeyQ' }, keys, true, false), 'pwsh')
  for (const code of ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'KeyQ']) {
    const event = { code, altKey: true }
    assert.equal(matchKey(event, keys, true, true), ['ArrowRight', 'ArrowDown'].includes(code) ? 'nextTab' : 'prevTab')
    assert.equal(matchKey(event, keys, true, false), undefined)
  }
})

test('启动目录遵循项目、profile、用户目录的优先级，普通文件不能充当目录', async () => {
  const project = resolve('src')
  const fallback = resolve('test')
  assert.equal(await startDirectory(project, fallback, 'wsl'), project)
  assert.equal(await startDirectory(resolve('package.json'), fallback, 'pwsh'), fallback)
  assert.equal(await startDirectory(undefined, fallback, 'wsl'), fallback)
  assert.equal(await startDirectory(undefined, undefined, 'wsl'), homedir())
})

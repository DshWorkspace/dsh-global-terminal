import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolve } from 'node:path'
import { homedir } from 'node:os'
import { projectKind, startDirectory } from '../src/directories.js'
import { profileFonts, profilesOf } from '../src/profiles.js'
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

test('Windows Terminal 字体按顺序补缺字，保留引号内的逗号、空格和转义字符', () => {
  assert.deepEqual(profileFonts('DejaVu Sans Mono for Powerline, WenQuanYi Zen Hei Mono'),
    ['DejaVu Sans Mono for Powerline', 'WenQuanYi Zen Hei Mono'])
  assert.deepEqual(profileFonts(` ,  Font   1 , "Font,  2", 'Font 3', A\\,B, C\\"D, `),
    ['Font 1', 'Font,  2', 'Font 3', 'A,B', 'C"D'])
  assert.deepEqual(profileFonts(), [])
})

test('双击选词使用 WT 全局分隔符，显式空串只保留空格', async () => {
  const { wordSeparator } = await profilesOf(source(settings))
  for (const c of ' /\\-.:|│') assert(wordSeparator.includes(c))
  assert(!wordSeparator.includes('_'))
  assert.equal((await profilesOf(source({ ...settings, wordDelimiters: '_' }))).wordSeparator, ' _')
  assert.equal((await profilesOf(source({ ...settings, wordDelimiters: '' }))).wordSeparator, ' ')
})

test('Windows Terminal 强调样式按 profile 覆盖，未指定的 shell 继承默认配置', async () => {
  const { profiles } = await profilesOf(source({ profiles: {
    defaults: { intenseTextStyle: 'bold' },
    list: [pwsh, { ...wsl, intenseTextStyle: 'none' }],
  } }))
  assert.equal(profiles.pwsh.appearance.intenseTextStyle, 'bold')
  assert.equal(profiles.wsl.appearance.intenseTextStyle, 'none')
})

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

test('目录菜单只接受可进入的绝对目录，失败时不能用 profile 目录代替', async () => {
  const fallback = resolve('test')
  const project = resolve('src')
  assert.equal(await startDirectory(project, fallback, 'directory'), project)
  for (const path of [undefined, 'src', '~', '', resolve('package.json'), resolve('missing-folder')]) {
    await assert.rejects(startDirectory(path, fallback, 'directory'), /绝对目录|无法进入指定目录/)
  }
})

test('自动新建区分 Windows 盘、挂载目录、WSL 共享和本地目录', () => {
  for (const path of ['C:\\Projects', 'D:/', '/mnt/c', '/mnt/d/项目', '\\\\files\\share']) {
    assert.equal(projectKind(path), 'pwsh', path)
  }
  for (const path of [undefined, '/mnt/cache', '/home/user', '\\\\wsl$\\Arch\\home', '\\\\wsl.localhost\\Arch\\home']) {
    assert.equal(projectKind(path), 'wsl', path)
  }
})

test('开关键可从页面或终端触发，允许重新绑定或禁用，遇到 DSH 冲突时让行', () => {
  const toggle = { altKey: true, code: 'Backquote' }
  const keys = resolveKeys({}, defaultKeys, free)
  assert.equal(matchKey(toggle, keys, false, false), 'toggle')
  assert.equal(matchKey(toggle, keys, true, true), 'toggle')
  for (const value of ['alt+q', '']) {
    const changed = resolveKeys({}, { ...defaultKeys, toggle: value }, free)
    assert.equal(matchKey(toggle, changed, true, true), undefined)
    assert.equal(matchKey({ altKey: true, code: 'KeyQ' }, changed, false, false), value ? 'toggle' : undefined)
  }
  const occupied = resolveKeys({}, defaultKeys, () => ({ conflicts: ['occupied'] }))
  assert.equal(matchKey(toggle, occupied, false, false), undefined)
})

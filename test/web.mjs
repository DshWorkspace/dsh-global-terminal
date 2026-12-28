import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'
import WebSocket from 'ws'
import { route } from '../src/protocol.js'
import { pathToFileURL } from 'node:url'
import pkg from '../package.json' with { type: 'json' }

const runtime = resolve('.runtime')
const home = await mkdtemp(join(runtime, 'web-'))
const dsh = process.env.DSH_BIN ?? 'dsh'
const tmp = join(home, 'tmp')
const a = join(home, 'alpha')
const b = join(home, 'beta')
const pack = resolve('artifacts', pkg.name + '-' + pkg.version + '.tgz')
const fixture = join(home, 'settings.json')
const settings = {
  defaultProfile: '{arch}',
  profiles: { list: [
    { guid: '{ps}', name: 'PowerShell 7', source: 'Windows.Terminal.PowershellCore' },
    { guid: '{arch}', name: 'ArchWSL', source: 'Windows.Terminal.Wsl', startingDirectory: b, colorScheme: 'Campbell', background: '#454545' },
  ] },
  actions: [
    { id: 'power', command: { action: 'newTab', index: 0 } },
    { id: 'default', command: { action: 'newTab' } },
  ],
  keybindings: [{ keys: 'ctrl+t', id: 'power' }, { keys: 'ctrl+alt+t', id: 'default' }, { keys: 'ctrl+alt+n', id: 'default' }],
}
const env = { ...process.env, HOME: home, TMPDIR: tmp, DSH_HOME: home, XDG_DATA_HOME: join(home, '.local'),
  npm_config_cache: join(runtime, 'npm-cache'), DEEPSEEK_API_KEY: 'local-fixture' }
const logs = []
const model = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
  const message = { id: 'msg_fixture', model: 'deepseek-v4-flash', usage: { input_tokens: 12, output_tokens: 1 } }
  if (!body.stream) return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
    ...message, type: 'message', role: 'assistant', content: [{ type: 'text', text: 'Test session' }], stop_reason: 'end_turn' }))
  const events = [
    { type: 'message_start', message },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Local fixture ready.' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 10 } },
    { type: 'message_stop' },
  ]
  res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(events.map(event =>
    'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''))
})
let host, page, browser, edge
async function start() {
  host = spawn(dsh, ['web', '--port', '0', '--no-open'], { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const ready = new Promise((accept, reject) => {
    createInterface({ input: host.stdout }).on('line', line => {
      if (line.startsWith('dsh web: ')) accept(line.slice('dsh web: '.length))
      else logs.push(line)
    })
    createInterface({ input: host.stderr }).on('line', line => logs.push(line))
    host.once('error', reject)
    host.once('exit', code => reject(new Error('DSH exit ' + code)))
  })
  return Promise.race([ready, delay(25000, 0, { ref: false }).then(() => { throw new Error('DSH 启动超时') })])
}
async function stop() {
  if (host && host.exitCode === null && host.signalCode === null) {
    host.kill('SIGTERM')
    await once(host, 'exit')
  }
}
async function openProject(name) {
  await page.getByText(name, { exact: true }).first().hover()
  await page.getByRole('button', { name: 'New session in ' + name, exact: true }).click()
  await page.locator('[data-slot="main"]').getByText(name, { exact: true }).first().waitFor()
  const input = page.locator('[data-slot="main"] [contenteditable="true"]:visible').first()
  await input.fill('hello ' + name)
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await page.locator('[data-chat-flow]:visible').getByText('Local fixture ready.', { exact: true }).first().waitFor()
}
const screen = () => page.locator('[data-global-screen] .xterm-rows')
const focused = () => page.locator('[data-global-screen] textarea:focus').waitFor({ state: 'attached' })
async function reopen() {
  await page.keyboard.press('Alt+Backquote')
  await page.locator('.dgt [aria-expanded=false]').waitFor()
  await page.keyboard.press('Alt+Backquote')
  await focused()
}
async function status(directory, activity) {
  await page.waitForFunction(([directory, activity]) => {
    const hint = document.querySelector('.dgt [role=tab][aria-selected=true]')?.title.split('\n')
    return hint?.some(line => line.endsWith(directory)) && hint.includes(activity)
  }, [directory, activity])
}
async function command(text) {
  await focused()
  await page.keyboard.insertText(text)
  await page.keyboard.press('Enter')
}
async function output(pattern, target = page) {
  await target.waitForFunction(source => new RegExp(source).test(document.querySelector('[data-global-screen] .xterm-rows')?.textContent), pattern.source)
}

async function checkWindowFocus(other, pid) {
  const keyboard = '[data-global-screen] textarea'
  const grid = '[data-global-screen] .xterm-screen'
  const wide = await page.locator(grid).evaluate(node => node.clientWidth)
  const passive = async () => {
    // xterm 只渲染可见行，用刷新后最近的命令确认进程和变量都在。
    await output(new RegExp('resumed=' + pid + ':177'), other)
    assert(await other.locator(keyboard).evaluate(node => node.readOnly))
    assert(!await page.locator(keyboard).evaluate(node => node.readOnly))
    assert.equal(await other.getByRole('button', { name: '接管输入' }).count(), 0)
  }
  // 只断开第二个页面的终端连接，保留 DSH 会话和另一个窗口的连接。
  await other.addInitScript(path => {
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args)
        if (new URL(this.url).pathname === path) window.terminalSocket = this
      }
    }
  }, route)
  await other.setViewportSize({ width: 1000, height: 940 })
  await other.goto(page.url())
  await passive()
  await page.bringToFront()
  await other.reload()
  await passive()
  await other.evaluate(() => window.terminalSocket.close())
  await other.locator(keyboard).waitFor({ state: 'detached' })
  await passive()
  await command('echo "kept=$$"')
  await output(new RegExp('kept=' + pid), other)
  assert.equal(await page.locator(grid).evaluate(node => node.clientWidth), wide)

  await other.bringToFront()
  // 聚焦和整条命令在宿主恢复前送出，确保首个按键不依赖接管回执。
  host.kill('SIGSTOP')
  try {
    await other.locator(grid).click()
    await other.keyboard.press('e')
    await other.keyboard.insertText('cho "narrow=$$"')
    await other.keyboard.press('Enter')
  } finally {
    host.kill('SIGCONT')
  }
  await output(new RegExp('narrow=' + pid), other)
  await other.waitForFunction(([grid, wide]) => document.querySelector(grid).clientWidth < wide - 200, [grid, wide])
  await page.locator(keyboard + '[readonly]').waitFor({ state: 'attached' })
  await page.bringToFront()
  await output(new RegExp('narrow=' + pid))
  await page.keyboard.press('e')
  await page.keyboard.insertText('cho "owner=$$"')
  await page.keyboard.press('Enter')
  await output(new RegExp('owner=' + pid))
  await page.waitForFunction(([grid, wide]) => document.querySelector(grid).clientWidth === wide, [grid, wide])
  await other.locator(keyboard + '[readonly]').waitFor({ state: 'attached' })
  console.log('后台加载、刷新和重连不抢占，双窗口聚焦切换、首键和尺寸跟随通过')
}

async function checkSidebarResize() {
  await command("PROMPT='DgtLeft> ' RPROMPT=DgtRight zsh -f")
  const prompts = () => screen().locator(':scope > div').filter({ hasText: /^DgtLeft>/ })
  await prompts().filter({ hasText: /DgtRight/ }).waitFor()
  const initial = await prompts().textContent()
  const handle = await page.locator('[data-side="sidebar"]').boundingBox()
  const x = handle.x + handle.width / 2
  const y = handle.y + handle.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  // 暂停本次测试启动的 DSH，让多次拖动发生在首个尺寸回执到达之前。
  host.kill('SIGSTOP')
  try {
    for (const dx of [120, 40, 140]) await page.mouse.move(x + dx, y, { steps: 6 })
  } finally {
    host.kill('SIGCONT')
  }

  await page.waitForFunction(length => [...document.querySelectorAll('[data-global-screen] .xterm-rows > div')]
    .some(row => /^DgtLeft>\s+DgtRight\s*$/u.test(row.textContent) && row.textContent.length < length - 10), initial.length)
  assert.equal(await prompts().count(), 1, '缩窄后不应留下错行的提示符')
  await page.mouse.move(x, y, { steps: 8 })
  await page.mouse.up()
  await page.waitForFunction(text => [...document.querySelectorAll('[data-global-screen] .xterm-rows > div')]
    .some(row => row.textContent === text), initial)
  await reopen()
  await output(/DgtLeft>\s+DgtRight/)
  assert.equal(await prompts().count(), 1, '宿主恢复的屏幕也应只有一行提示符')
  await command('exit')
  console.log('连续拖动侧栏、延迟回执和终端快照通过')
}

async function checkPalette() {
  // 同一个 ANSI 色块应跟随程序的 OSC 覆盖，重置后恢复 Windows Terminal 的 Campbell 红色。
  const color = expected => page.waitForFunction(expected =>
    [...document.querySelectorAll('[data-global-screen] .xterm-rows span')].some(node =>
      node.textContent === 'DgtColor' && getComputedStyle(node).backgroundColor === expected), expected)
  await command("printf '\\033[41mDgtColor\\033[0m\\n'")
  await color('rgb(197, 15, 31)')
  await command("printf '\\033]4;1;#234567\\007'")
  await color('rgb(35, 69, 103)')
  await command("printf '\\033]104;1\\007'")
  await color('rgb(197, 15, 31)')
  console.log('Windows Terminal 的 ANSI 配色、OSC 覆盖和重置通过')
}

async function checkClipboard() {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin })
  await page.evaluate(() => navigator.clipboard.writeText('DgtPaste'))
  // 验证 shell 收到 Ctrl+A 的原始字节，不依赖用户的行编辑键位。
  await command("printf 'Dgt%s\\n' Ready; read -r key; printf 'DgtKey<%d>\\n' \"'$key\"")
  await output(/DgtReady/)
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Enter')
  await output(/DgtKey<1>/)
  // 按 DSH 终端约定把全选事件发给输入框，复制应同时包含命令前后的两行输出。
  const keyboard = page.locator('[data-global-screen] textarea:focus')
  assert(await keyboard.evaluate(input => input.matches('[data-terminal-input]')))
  await keyboard.dispatchEvent('dsh-terminal-select-all', { bubbles: false })
  await page.keyboard.press('Control+c')
  const selection = await page.evaluate(() => navigator.clipboard.readText())
  assert.match(selection, /DgtReady[\s\S]*DgtKey<1>/)

  await command("printf 'Dgt%s\\n' Clipboard")
  const line = await screen().locator(':scope > div').filter({ hasText: /^DgtClipboard\s*$/u }).boundingBox()
  // 保留一段尚未提交的输入，确认复制没有同时向 shell 发送中断。
  await page.keyboard.insertText('echo cancel-')
  await page.mouse.dblclick(line.x + 20, line.y + line.height / 2)
  await page.locator('[data-global-screen] .xterm-selection > div').first().waitFor()
  await page.keyboard.press('Control+c')
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'DgtClipboard')
  await page.context().clearPermissions()

  const rows = await screen().elementHandle()
  await page.keyboard.press('Control+v')
  await output(/echo cancel-DgtClipboard/)
  await page.keyboard.press('Control+c')
  await page.keyboard.insertText("printf 'paste<%s>\\n' '")
  await page.keyboard.press('Control+v')
  // 右键菜单与键盘粘贴共用原生 paste 事件，连续粘贴能暴露遗留的 quoted-insert。
  await page.locator('[data-global-screen] textarea').evaluate(input => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', '_menu')
    input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData }))
  })
  await page.keyboard.insertText("'")
  await page.keyboard.press('Enter')
  await output(/paste<DgtClipboard_menu>/)
  assert(await rows.evaluate(node => node.isConnected), '取消粘贴行不应重载终端')
  console.log('Ctrl+A 透传、终端全选、选区复制、连续粘贴和无选区取消输入通过')
}

async function rename(tab, initial, value, key = 'Enter') {
  await tab.dblclick()
  const editor = page.getByRole('textbox', { name: '重命名终端' })
  assert.equal(await editor.inputValue(), initial)
  await editor.fill(value)
  await editor.press(key)
  await editor.waitFor({ state: 'detached' })
}

async function dragDivider(panel, width) {
  const handle = await panel.getByRole('separator', { name: '调整标签栏宽度' }).boundingBox()
  const list = panel.getByRole('tablist')
  const before = await list.boundingBox()
  const dx = (width - before.width) * (await panel.getAttribute('data-position') === 'left' ? 1 : -1)
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 12)
  await page.mouse.down()
  await page.mouse.move(handle.x + handle.width / 2 + dx, handle.y + 12, { steps: 6 })
  await page.mouse.up()
  assert(Math.abs((await list.boundingBox()).width - width) < 3)
}

async function checkTab(panel, number, title) {
  const row = panel.locator('.dgt-item').nth(number - 1)
  await row.getByRole('tab', { name: title, exact: true }).waitFor()
  assert.equal(await row.getByRole('tab').textContent(), title)
  assert.equal(await row.getByRole('button', { name: '关闭终端 ' + number }).textContent(), String(number))
}

async function checkBadges(panel) {
  const tab = panel.getByRole('tab').first()
  const close = panel.getByRole('button', { name: '关闭终端 1' })
  const number = close.locator('span')
  const icon = close.locator('svg')
  const styles = () => panel.locator('.dgt-close').evaluateAll(nodes => nodes.map(node => {
    const { borderRadius, backgroundColor } = getComputedStyle(node)
    return { borderRadius, backgroundColor }
  }))
  await page.mouse.move(0, 0)
  assert(await number.isVisible() && !await icon.isVisible())
  const initial = await styles()
  assert.equal(initial[0].borderRadius, '50%')
  assert.notEqual(initial[1].borderRadius, '50%')
  assert.notEqual(initial[0].backgroundColor, initial[1].backgroundColor)
  const bounds = await tab.boundingBox()
  await tab.hover()
  assert(!await number.isVisible() && await icon.isVisible())
  assert.deepEqual(await styles(), initial)
  assert.deepEqual(await tab.boundingBox(), bounds)
  await page.mouse.move(0, 0)
  await tab.focus()
  await page.keyboard.press('Tab')
  assert(await close.evaluate(button => button === document.activeElement))
  assert(!await number.isVisible() && await icon.isVisible())
  await panel.locator('.xterm-screen').click()
  await number.waitFor()
}

try {
  await Promise.all([tmp, a, b, join(home, 'storages')].map(path => mkdir(path)))
  await writeFile(join(home, ".zshrc"), "")
  const now = new Date().toISOString()
  const workspaces = Object.fromEntries([['Alpha', a], ['Beta', b], ['WinDrive', '/mnt/c/Windows']].map(([title, path]) =>
    [randomUUID(), { path, title, sessionIds: [], createdAt: now, updatedAt: now }]))
  const workspaceIds = Object.keys(workspaces)
  await writeFile(join(home, 'storages/workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 }, tables: { workspaces },
    global: { initialized: true, workspaceIds, defaultWorkspaceId: workspaceIds[0], archivedSessionIds: [], pinnedSessionIds: [] },
  }))
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  env.DEEPSEEK_BASE_URL = 'http://127.0.0.1:' + model.address().port
  await promisify(execFile)(dsh, ['plugin', '--profile', 'web', 'add', pack, '--store-dir', join(runtime, 'pnpm-store')], { env, timeout: 120000 })
  await writeFile(fixture, JSON.stringify(settings))
  await writeFile(join(home, 'profiles/web/cordis.patch.yml'), '- id: dsh-global-terminal\n  config:\n    settingsPath: ' + JSON.stringify(fixture) + '\n')
  const url = await start()
  const origin = new URL(url).origin
  const anonymous = new WebSocket(origin.replace('http:', 'ws:') + route, { origin })
  const [, refusal] = await once(anonymous, 'unexpected-response')
  assert([401, 403].includes(refusal.statusCode))
  refusal.destroy()
  if (process.env.DSH_TEST_EDGE) {
    const sync = resolve(process.env.DSH_TERMINAL_SYNC ?? '../dsh-auto-terminal')
    const { startWindowsEdge } = await import(pathToFileURL(join(sync, 'test/windows-edge.mjs')))
    edge = await startWindowsEdge(process.env.DSH_TEST_EDGE, join(tmp, 'edge'))
  }
  browser = edge?.browser ?? await chromium.launch({ executablePath: process.env.CHROMIUM_BIN, env: { ...process.env, TMPDIR: runtime } })
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1450, height: 940 } })
  page = await context.newPage()
  page.setDefaultTimeout(11000)
  page.on('pageerror', e => logs.push(e.stack))
  page.on('console', m => { if (['warning', 'error'].includes(m.type())) logs.push(m.text()) })
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await page.goto(url)
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  const panel = page.locator('.dgt')
  const tabs = panel.getByRole('tab')
  const active = panel.locator('[role=tab][aria-selected=true]')
  const sidebar = page.locator('[data-slot="sidebar"]').locator('..')
  await panel.getByRole('button', { name: 'ArchWSL' }).waitFor()
  await panel.getByText('快捷键', { exact: true }).click()
  // DSH 只在 Web Windows 注册 Ctrl+Alt+N，Linux 下这个组合仍由同步的配置提供。
  const windows = await page.evaluate(() => navigator.platform.startsWith('Win'))
  await page.getByRole('dialog').getByText(windows ? 'Ctrl+Alt+N · DSH 已占用' : 'Ctrl+Alt+N · ArchWSL').waitFor()
  await page.getByRole('dialog').getByText('Ctrl+Alt+T · ArchWSL').waitFor()
  await page.getByRole('dialog').getByText('取消', { exact: true }).click()
  await openProject('Alpha')
  const sidebarBox = await sidebar.boundingBox()
  // 普通输入不必查询弹窗；匹配的快捷键仍需让位给已打开的弹窗。
  const modalChecks = await page.evaluate(() => {
    const dialog = document.createElement('dialog')
    dialog.open = true
    document.body.append(dialog)
    const query = document.querySelector
    let checks = 0
    document.querySelector = function (...args) {
      const found = query.apply(this, args)
      if (found === dialog) checks++
      return found
    }
    try {
      const press = code => dialog.dispatchEvent(new KeyboardEvent('keydown', {
        bubbles: true, cancelable: true, code, altKey: code === 'Backquote',
      }))
      const typed = press('KeyA')
      const ordinary = checks
      const shortcut = press('Backquote')
      return { typed, ordinary, shortcut, guarded: checks > ordinary }
    } finally {
      delete document.querySelector
      dialog.remove()
    }
  })
  assert.deepEqual(modalChecks, { typed: true, ordinary: 0, shortcut: true, guarded: true })
  await page.keyboard.press('Alt+Backquote')
  await checkTab(panel, 1, 'alpha')
  assert.deepEqual(await sidebar.boundingBox(), sidebarBox)
  const main = await page.locator('[data-slot="main"]').locator('..').boundingBox()
  const expanded = await panel.boundingBox()
  assert(expanded.x >= sidebarBox.x + sidebarBox.width && expanded.width === main.width)
  assert.equal(expanded.y + expanded.height, main.y + main.height)
  await checkSidebarResize()
  await command('export PROBE=177; echo "PID=$$ val=$PROBE"; pwd')
  await output(/PID=\d+ val=177/)
  const pid = /PID=(\d+) val=177/u.exec(await screen().textContent())[1]
  assert((await screen().textContent()).includes(a), '未在 Alpha 目录启动 WSL')
  console.log('WSL 已启动，PID', pid)
  await checkPalette()
  await checkClipboard()
  await command('sleep 3 && echo "done=$$"')
  await panel.getByRole('tab', { name: /sleep 3 && echo "done=\$\$"/ }).waitFor()
  await rename(active, 'alpha', '编译')
  await panel.getByRole('tab', { name: /编译/ }).waitFor()
  assert((await active.getAttribute('title')).includes('编译\nWSL\n' + a))
  await page.keyboard.press('Alt+Backquote')
  await panel.locator('[data-global-screen]').waitFor({ state: 'detached' })
  await page.keyboard.press('Alt+Backquote')
  await output(new RegExp('done=' + pid))
  assert.equal(await tabs.count(), 1)
  await rename(active, '编译', '不保存', 'Escape')
  assert.match(await active.textContent(), /编译/)
  await rename(active, '编译', '')
  await checkTab(panel, 1, 'alpha')
  console.log('快捷键自动创建、侧栏全高、命令标题、改名和清空恢复通过')
  await openProject('Beta')
  await reopen()
  assert.equal(await tabs.count(), 2, '没有匹配的终端时应按项目新建')
  await command('mkdir 子目录 && cd 子目录')
  await status(b + '/子目录', '空闲')
  await checkTab(panel, 2, '子目录')
  await rename(active, '子目录', 'Beta 编译')
  await active.getByText('Beta 编译').waitFor()
  await panel.locator('.xterm-screen').click()
  await command('sleep 120')
  await status(b + '/子目录', '忙碌')
  await tabs.first().click()
  await reopen()
  await output(new RegExp('done=' + pid))
  assert.equal(await tabs.count(), 2, '项目内全部忙时保留原标签')
  await page.keyboard.press('Alt+1')
  await checkTab(panel, 3, 'beta')
  await status('\\beta', '空闲')
  await context.grantPermissions(['clipboard-write'], { origin })
  await page.evaluate(() => navigator.clipboard.writeText('DgtPowerShellPaste'))
  await context.clearPermissions()
  await page.keyboard.press('Control+v')
  await output(/DgtPowerShellPaste/)
  await page.keyboard.press('Control+c')
  await command('Write-Output ("PSOK" + (40+2)); (Get-Location).Path')
  await output(/PSOK42/)
  console.log('PowerShell 7 粘贴、取消当前行、后续输入通过')
  await output(/\\beta/)
  await command('Start-Sleep -Seconds 2')
  await panel.getByRole('tab', { name: /Start-Sleep -Seconds 2/ }).waitFor()
  await status('\\beta', '空闲')
  await checkTab(panel, 3, 'beta')
  await tabs.nth(1).click()
  await reopen()
  await output(/PSOK42/)
  await command('Set-Location -LiteralPath ..\\alpha')
  await status('\\alpha', '空闲')
  await checkTab(panel, 3, 'alpha')
  await tabs.nth(1).click()
  await focused()
  await page.keyboard.press('Control+c')
  await status(b + '/子目录', '空闲')
  await tabs.last().click()
  await reopen()
  assert.equal(await active.textContent(), 'Beta 编译')
  await command('exit')
  await tabs.nth(2).waitFor({ state: 'detached' })
  await tabs.last().click()
  await command('Set-Location -LiteralPath ..\\beta')
  await status('\\beta', '空闲')
  console.log('展开时按实际目录匹配，跨 shell 优先空闲，全部忙时保留原标签')
  await checkTab(panel, 1, 'alpha')
  await checkTab(panel, 2, 'beta')
  assert.equal(await tabs.locator('svg').count(), 0)
  await checkBadges(panel)
  const barItems = panel.locator('.dgt-bar [aria-expanded], .dgt-bar [role=tab], .dgt-bar > button, .dgt-tools')
  const boxes = await barItems.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()))
  assert(boxes.length >= 6 && boxes.every((rect, i) => Math.abs(rect.y - boxes[0].y) < 6 && (!i || rect.x > boxes[i - 1].x)))
  assert(Math.abs(boxes.at(-1).right - expanded.x - expanded.width) <= 10)
  await page.setViewportSize({ width: 530, height: 860 })
  await page.waitForFunction(() => document.querySelector('.dgt-tools').getBoundingClientRect().y >
    document.querySelector('.dgt-bar').getBoundingClientRect().y + 20)
  assert(await panel.locator('.dgt-bar').evaluate(bar => bar.scrollWidth === bar.clientWidth))
  await page.setViewportSize({ width: 1450, height: 940 })
  console.log('PowerShell 从 Beta 项目启动')
  for (const [side, key] of [['left', 'ArrowUp'], ['bottom', 'ArrowRight'], ['right', 'ArrowLeft'], ['top', 'ArrowDown']]) {
    const vertical = side === 'left' || side === 'right'
    const before = await active.textContent()
    if (vertical) await panel.locator('select').selectOption(side)
    else {
      await panel.getByRole('button', { name: '终端设置' }).click()
      const dialog = page.getByRole('dialog', { name: '终端设置' })
      await dialog.getByRole('combobox', { name: '标签栏位置' }).selectOption(side)
      await dialog.getByRole('button', { name: '保存' }).click()
    }
    await focused()
    assert.equal(await active.textContent(), before)
    await page.keyboard.press('Alt+' + key)
    await page.waitForFunction(text => document.querySelector('.dgt [aria-selected="true"]')?.textContent !== text, before)
    await focused()
    const tab = await tabs.first().boundingBox()
    const body = await panel.locator('.dgt-pane').boundingBox()
    assert({ left: tab.x < body.x, right: tab.x > body.x, top: tab.y < body.y, bottom: tab.y > body.y }[side])
    if (vertical) {
      assert(Math.abs(body.height - expanded.height) <= 1)
      const bar = panel.locator('.dgt-bar')
      await dragDivider(panel, side === 'left' ? 110 : 180)
      const bounds = await bar.boundingBox()
      const buttons = await bar.getByRole('button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()))
      assert.equal(buttons.length, 4)
      assert(buttons.every(rect => rect.y === buttons[0].y && rect.left >= bounds.x && rect.right <= bounds.x + bounds.width))
      assert(bounds.y + bounds.height <= tab.y && bounds.width === (await panel.getByRole('tablist').boundingBox()).width)
      if (side === 'left') await checkBadges(panel)
      const first = side === 'left' ? 'beta' : 'alpha'
      await tabs.first().dragTo(tabs.last())
      await checkTab(panel, 1, first)
    }
  }
  await page.keyboard.press('Alt+ArrowLeft')
  await output(new RegExp('done=' + pid))
  await command('sleep 2; echo "after=$$:$PROBE"')
  await page.reload()
  await output(new RegExp('after=' + pid + ':177'))
  await panel.locator('.xterm-screen').click()
  await command('echo "resumed=$$:$PROBE"')
  await output(new RegExp('resumed=' + pid + ':177'))
  console.log('四边布局、四向切换、刷新后后台输出和原进程输入通过')
  settings.profiles.list[1].background = '#112233'
  settings.keybindings.push({ keys: 'alt+q', id: 'default' })
  await writeFile(fixture, JSON.stringify(settings))
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-global-screen]')
    return node && getComputedStyle(node).backgroundColor === 'rgb(17, 34, 51)'
  })
  await page.keyboard.press('Alt+q')
  await checkTab(panel, 3, 'beta')
  await command('echo "hot=$$"')
  await output(/hot=\d+/)
  assert(!(await screen().textContent()).includes('hot=' + pid))
  await command('sleep 1; exit')
  await active.getByText('sleep 1; exit').waitFor()
  await tabs.first().click()
  await tabs.nth(2).waitFor({ state: 'detached' })
  await output(new RegExp('resumed=' + pid + ':177'))
  console.log('匿名连接被拒、DSH 冲突避让、Windows Terminal 配色及快捷键热更新通过')
  const other = await context.newPage()
  other.setDefaultTimeout(12000)
  await rename(active, 'alpha', '跨窗口名称')
  await panel.getByRole('tab', { name: /跨窗口名称/ }).waitFor()
  await panel.locator('.xterm-screen').click()
  await checkWindowFocus(other, pid)
  await other.locator('.dgt').getByRole('tab', { name: /跨窗口名称/ }).waitFor()
  // Edge 会节流后台页面的鼠标拖放和动画帧，先把实际操作的窗口切回前台。
  await page.bringToFront()
  await panel.locator('select').selectOption('right')
  await tabs.first().dragTo(tabs.last())
  await checkTab(other.locator('.dgt'), 2, '跨窗口名称')
  await tabs.last().dragTo(tabs.first())
  await checkTab(other.locator('.dgt'), 1, '跨窗口名称')
  await other.close()
  await panel.locator('[aria-expanded=true]').click()
  await panel.locator('[aria-expanded=false]').click()
  await status('\\beta', '空闲')
  assert.equal(await active.textContent(), 'beta')
  await tabs.first().click()
  await output(new RegExp('owner=' + pid))
  console.log('多窗口共享、收起再展开通过')
  await panel.getByRole('button', { name: '关闭终端 2' }).click()
  await tabs.nth(1).waitFor({ state: 'detached' })
  const address = page.url()
  await page.close()
  page = await context.newPage()
  page.setDefaultTimeout(12000)
  await page.goto(address)
  await output(new RegExp('owner=' + pid))
  await page.locator('.dgt .xterm-screen').click()
  await command('echo "reopened=$$:$PROBE"')
  await output(new RegExp('reopened=' + pid + ':177'))
  console.log('关闭所有 DSH 页面后仍能接回原进程')
  await page.locator('.dgt [role=tab]').click({ button: 'middle' })
  const empty = page.locator('.dgt')
  await empty.getByRole('button', { name: '展开终端', exact: true }).waitFor()
  await empty.getByRole('button', { name: '新建 ArchWSL' }).click()
  await checkTab(empty, 1, 'beta')
  await empty.getByRole('button', { name: '终端设置' }).click()
  const dialog = page.getByRole('dialog', { name: '终端设置' })
  await dialog.getByRole('combobox').selectOption('top')
  await dialog.getByRole('textbox').first().fill('')
  await dialog.getByRole('button', { name: '取消' }).click()
  await empty.locator('.xterm-screen').click()
  await command('exit 7')
  await empty.getByRole('button', { name: '展开终端', exact: true }).waitFor()
  console.log('最后一个终端主动退出或手动关闭后自动收起')
  await openProject('WinDrive')
  await page.locator('.dgt [aria-expanded=false]').click()
  await checkTab(empty, 1, 'Windows')
  assert.equal(await empty.getByRole('tab').getAttribute('aria-description'), 'PowerShell 7')
  await command('(Get-Location).Path')
  await output(/C:\\Windows/)
  await page.keyboard.press('Alt+2')
  await focused()
  await checkTab(empty, 2, 'Windows')
  assert.equal(await empty.locator('[aria-selected=true]').getAttribute('aria-description'), 'WSL')
  await command('echo "shutdown=$$"')
  await output(/shutdown=\d+/)
  const shutdownPid = /shutdown=(\d+)/u.exec(await screen().textContent())[1]
  console.log('Windows 盘自动新建 PowerShell，显式新建可选 WSL')
  await stop()
  for (const ended of [pid, shutdownPid]) assert.throws(() => process.kill(Number(ended), 0), { code: 'ESRCH' })
  console.log('DSH 退出后清理进程通过')
} catch (error) {
  console.error(logs.slice(-28).join('\n').slice(-3800))
  if (page && !page.isClosed()) {
    console.error((await page.locator('body').innerText()).slice(-1000))
    await page.screenshot({ path: join(runtime, 'failure.png') }).catch(reason => console.error(reason.message))
  }
  throw error
} finally {
  // connectOverCDP 的 close 只会断开调试连接，先要求隔离实例本身退出。
  if (edge && browser.isConnected()) {
    const session = await browser.newBrowserCDPSession()
    await session.send('Browser.close').catch(() => {})
  }
  await browser?.close()
  await edge?.close()
  await stop()
  model.close()
  await rm(home, { recursive: true, force: true, maxRetries: 5 })
}

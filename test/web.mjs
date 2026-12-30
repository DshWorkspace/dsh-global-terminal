import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { chromium, firefox } from 'playwright-core'
import WebSocket from 'ws'
import { route } from '../src/protocol.js'
import { pathToFileURL } from 'node:url'
import pkg from '../package.json' with { type: 'json' }
import { checkChineseSelection, checkTerminals, copySelection } from './terminals.mjs'
import { checkMobile, phone } from './mobile.mjs'

const runtime = resolve('.runtime')
const home = await mkdtemp(join(runtime, 'web-'))
// Chromium 的临时 socket 路径长度有限。浏览器资料目录直接放在项目测试目录。
process.env.TMPDIR = runtime
const dsh = process.env.DSH_BIN ?? 'dsh'
const tmp = join(home, 'tmp')
const a = join(home, 'alpha')
const b = join(home, 'beta')
const pack = resolve('artifacts', pkg.name + '-' + pkg.version + '.tgz')
const syncPack = process.env.DSH_TEST_SYNC
const fixture = join(home, 'settings.json')
const settings = {
  defaultProfile: '{arch}',
  profiles: { list: [
    { guid: '{ps}', name: 'PowerShell 7', source: 'Windows.Terminal.PowershellCore', font: { face: 'PowerShell Fixture' } },
    { guid: '{arch}', name: 'ArchWSL', source: 'Windows.Terminal.Wsl', startingDirectory: b,
      font: { face: 'WSL Fixture, "中文 Fixture"' }, colorScheme: 'Campbell', background: '#454545' },
  ] },
  actions: [
    { id: 'power', command: { action: 'newTab', index: 0 } },
    { id: 'default', command: { action: 'newTab' } },
  ],
  keybindings: [{ keys: 'ctrl+t', id: 'power' }, { keys: 'ctrl+alt+t', id: 'default' }, { keys: 'ctrl+alt+n', id: 'default' }],
}
const env = { ...process.env, HOME: home, TMPDIR: tmp, DSH_HOME: home, XDG_DATA_HOME: join(home, '.local'),
  ZDOTDIR: home, SHELL: '/bin/zsh',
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
const chatInput = () => page.locator('[data-slot="main"] [contenteditable="true"]:visible').first()
async function openProject(name) {
  const conversation = page.locator('[data-conversation-session]:visible')
  const reply = page.locator('[data-chat-flow]:visible').getByText('Local fixture ready.', { exact: true }).first()
  await page.getByText(name, { exact: true }).first().hover()
  await page.getByRole('button', { name: 'New session in ' + name, exact: true }).click()
  // 同项目连续新建时工作区名称不变，必须等主视图交接后才能向新输入框填写内容。
  await reply.waitFor({ state: 'hidden' })
  await page.locator('[data-slot="main"]').getByText(name, { exact: true }).first().waitFor()
  await chatInput().fill('hello ' + name)
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await reply.waitFor()
  return conversation.getAttribute('data-conversation-session')
}
// 本地模型对所有会话返回相同标题，按主视图的会话 ID 找回侧栏对应行。
async function switchSession(id, directory, activity = '空闲') {
  await page.getByRole('tree').locator('[data-row-key="session:' + id + '"]').click()
  await page.locator('[data-conversation-session="' + id + '"]:visible').waitFor()
  await status(directory, activity)
  assert(await page.locator('[data-global-screen] textarea').evaluate(input => input.readOnly && !input.matches(':focus')),
    '跟随切换不应聚焦终端或接管输入')
}
const screen = () => page.locator('[data-global-screen] .xterm-rows')
const focused = () => page.locator('[data-global-screen] textarea:focus').waitFor({ state: 'attached' })
async function refocusFrom(target) {
  const current = await page.locator('[data-global-screen]').elementHandle()
  await target.press('Alt+Backquote')
  assert(await current.evaluate(node => node === document.activeElement), '失焦时开关键应聚焦原终端')
  await focused()
  await current.dispose()
}
async function reopen() {
  const previous = await page.locator('[data-global-screen]').elementHandle()
  await page.keyboard.press('Alt+Backquote')
  await page.locator('[data-dgt-trigger][aria-expanded=false], .dgt [aria-expanded=false]').first().waitFor()
  assert(await previous.evaluate(node => !node.isConnected && !node.shadowRoot.childElementCount
    && !node.shadowRoot.adoptedStyleSheets.length), '收起后应释放屏幕及其样式')
  await previous.dispose()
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
  await target.locator('[data-global-screen] .xterm-rows').filter({ hasText: pattern }).waitFor()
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
  await other.waitForFunction(wide => document.querySelector('[data-global-screen]').shadowRoot.querySelector('.xterm-screen').clientWidth < wide - 200, wide)
  await page.locator(keyboard + '[readonly]').waitFor({ state: 'attached' })
  await page.bringToFront()
  await output(new RegExp('narrow=' + pid))
  await page.keyboard.press('e')
  await page.keyboard.insertText('cho "owner=$$"')
  await page.keyboard.press('Enter')
  await output(new RegExp('owner=' + pid))
  await page.waitForFunction(wide => document.querySelector('[data-global-screen]').shadowRoot.querySelector('.xterm-screen').clientWidth === wide, wide)
  await other.locator(keyboard + '[readonly]').waitFor({ state: 'attached' })
  console.log('后台加载、刷新和重连不抢占，双窗口聚焦切换、首键和尺寸跟随通过')
}

async function checkSidebarResize() {
  await command("PROMPT='DgtLeft> ' RPROMPT=DgtRight zsh -f")
  const prompts = () => screen().locator(':scope > div').filter({ hasText: /^DgtLeft>/ })
  await prompts().filter({ hasText: /DgtRight/ }).waitFor()
  const initial = await prompts().textContent()
  assert(initial.indexOf('DgtRight') >= 80, '右提示符应位于 xterm 初始的 80 列以外')
  // 整屏 textContent 会拼接相邻行，必须逐行比对，才能发现右提示符换行或左移。
  async function checkRestoredPrompt() {
    await prompts().first().waitFor()
    assert.deepEqual(await prompts().allTextContents(), [initial], '快照应在原列宽下恢复完整的一行提示符')
  }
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

  await page.waitForFunction(length => [...document.querySelector('[data-global-screen]').shadowRoot.querySelectorAll('.xterm-rows > div')]
    .some(row => /^DgtLeft>\s+DgtRight\s*$/u.test(row.textContent) && row.textContent.length < length - 10), initial.length)
  assert.equal(await prompts().count(), 1, '缩窄后不应留下错行的提示符')
  await page.mouse.move(x, y, { steps: 8 })
  await page.mouse.up()
  await page.waitForFunction(text => [...document.querySelector('[data-global-screen]').shadowRoot.querySelectorAll('.xterm-rows > div')]
    .some(row => row.textContent === text), initial)
  await reopen()
  await checkRestoredPrompt()
  await page.keyboard.press('Alt+2')
  const second = page.locator('.dgt [role=tab]').nth(1)
  await second.waitFor()
  await focused()
  await page.keyboard.press('Alt+ArrowLeft')
  await checkRestoredPrompt()
  await page.getByRole('button', { name: '关闭终端 2' }).click()
  await second.waitFor({ state: 'detached' })
  await page.reload()
  await checkRestoredPrompt()
  await page.locator('[data-global-screen] .xterm-screen').click()
  await command('exit')
  await status(a, '空闲')
  console.log('连续拖动侧栏、延迟回执及收起、切换、刷新后恢复提示符列宽通过')
}

async function checkScroll() {
  const styles = await page.locator('[data-global-screen] .xterm style').elementHandles()
  const last = screen().getByText('Scroll3000', { exact: true })
  const start = performance.now()
  await command("printf 'Scroll%04d\\n' {1..3000}")
  await last.waitFor()
  console.log('连续输出 3000 行至末行可见', Math.round(performance.now() - start), 'ms')
  assert(styles.length > 0)
  assert.equal(await page.locator('[data-global-screen] .xterm style').count(), styles.length)
  for (const style of styles) {
    assert(await style.evaluate(node => node.isConnected))
    await style.dispose()
  }
  await screen().hover({ force: true })
  await page.mouse.wheel(0, -600)
  await last.waitFor({ state: 'detached' })
  await page.mouse.wheel(0, 1200)
  await last.waitFor()
  const grid = await page.locator('[data-global-screen] .xterm-screen').elementHandle()
  const width = await grid.evaluate(node => node.clientWidth)
  await page.locator('.dgt').evaluate(panel => { panel.style.zoom = '125%' })
  await page.waitForFunction(([node, width]) => node.clientWidth < width * 0.85, [grid, width])
  await page.locator('.dgt').evaluate(panel => { panel.style.zoom = '' })
  await page.waitForFunction(([node, width]) => node.clientWidth === width, [grid, width])
  await grid.dispose()
  await last.waitFor()
}

async function checkChatShortcuts() {
  await chatInput().press('Control+/')
  const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
  await shortcuts.waitFor()
  await page.keyboard.press('Escape')
  await shortcuts.waitFor({ state: 'hidden' })
}

async function checkInput() {
  await focused()
  // xterm 重绘时会替换光标单元格，在同一帧内取当前节点和样式。
  await page.waitForFunction(() => {
    const cursor = document.querySelector('[data-global-screen]').shadowRoot.querySelector('.xterm-cursor')
    if (!cursor) return false
    const style = getComputedStyle(cursor)
    return style.getPropertyValue('--terminal-cursor') && style.animationName === 'terminal-cursor-blink'
  })
  // 模拟输入法在 Shift 松开前直接提交英文。用 shell 输出同时检查漏发和重复提交。
  await page.keyboard.type("printf 'Shift<%s>\\n' ")
  await page.keyboard.down('Shift')
  await page.keyboard.insertText('git')
  await page.keyboard.up('Shift')
  await page.keyboard.press('Enter')
  await output(/Shift<git>/)
  await checkIme()
  console.log('DSH 快捷键、光标动画、Shift 上屏、输入法组合和延迟提交通过')
}

async function checkIme(whileComposing) {
  const bottom = page.locator('[data-global-screen]')
  const input = bottom.locator('textarea:focus')
  await page.keyboard.type("printf 'Ime<%s>\\n' ")
  // 同时覆盖 xterm 自己处理的组合输入和 keyCode 229 之后才到达的中文提交。
  await input.evaluate(el => {
    const composing = { bubbles: true, composed: true, data: '中' }
    el.dispatchEvent(new CompositionEvent('compositionstart', composing))
    el.value += '中'
    el.dispatchEvent(new CompositionEvent('compositionupdate', composing))
  })
  await bottom.locator('.composition-view.active').filter({ hasText: '中' }).waitFor()
  await whileComposing?.()
  await input.evaluate(async el => {
    const next = () => new Promise(resolve => setTimeout(resolve, 0))
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, composed: true, data: '中' }))
    await next()
    const key = { key: 'Process', keyCode: 229, bubbles: true, composed: true }
    el.dispatchEvent(new KeyboardEvent('keydown', key))
    await next()
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: '文' }))
    el.dispatchEvent(new KeyboardEvent('keyup', key))
    await next()
  })
  await page.keyboard.press('Enter')
  await output(/Ime<中文>/)
}

async function checkPalette() {
  // 同一个 ANSI 色块应跟随程序的 OSC 覆盖，重置后恢复 Windows Terminal 的 Campbell 红色。
  const color = expected => page.waitForFunction(expected =>
    [...document.querySelector('[data-global-screen]').shadowRoot.querySelectorAll('.xterm-rows span')].some(node =>
      node.textContent === 'DgtColor' && getComputedStyle(node).backgroundColor === expected), expected)
  await command("printf '\\033[41mDgtColor\\033[0m\\n'")
  await color('rgb(197, 15, 31)')
  await command("printf '\\033]4;1;#234567\\007'")
  await color('rgb(35, 69, 103)')
  await command("printf '\\033]104;1\\007'")
  await color('rgb(197, 15, 31)')
  console.log('Windows Terminal 的 ANSI 配色、OSC 覆盖和重置通过')
}

async function checkIntenseText() {
  // Campbell 的白色和亮白色都满足最低对比度，可以独立验证 SGR 1 对颜色和字重的影响。
  const white = 'rgb(204, 204, 204)'
  const bright = 'rgb(242, 242, 242)'
  await command("printf '\\033[1;37mDgtIntense\\033[0m\\n'")
  const rows = await screen().elementHandle()
  const expectStyle = (weight, color) => page.waitForFunction(([rows, weight, color]) => {
    const node = [...rows.querySelectorAll('span')].find(el => el.textContent === 'DgtIntense')
    if (!node) return false
    const style = getComputedStyle(node)
    return style.fontWeight === weight && style.color === color
  }, [rows, weight, color])
  await expectStyle('400', bright)

  // 只改配置，不再向 PTY 写入。切换模式和删除配置都应重绘之前输出的文字。
  const next = structuredClone(settings)
  for (const [mode, weight, color] of [
    ['all', '700', bright], ['bold', '700', white], ['none', '400', white], [undefined, '400', bright],
  ]) {
    next.profiles.list[1].intenseTextStyle = mode
    await writeFile(fixture, JSON.stringify(next))
    await expectStyle(weight, color)
  }
  await rows.dispose()
  console.log('Windows Terminal 强调样式的默认值、四种模式和热更新通过')
}

async function checkClipboard() {
  if (browser.browserType().name() === 'chromium') await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin })
  await page.evaluate(() => navigator.clipboard.writeText('DgtPaste'))
  // 验证终端聚焦时 Ctrl+A 和 Ctrl+/ 的原始字节，不依赖用户的行编辑键位。
  await command("printf 'Dgt%s\\n' Ready; read -r keys; printf '%s' \"$keys\" | od -An -tx1")
  await output(/DgtReady/)
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Control+/')
  await page.keyboard.press('Enter')
  const controls = /DgtReady[\s\S]*01 1f/
  await output(controls)
  // 按 DSH 终端约定把全选事件发给输入框，复制应同时包含命令前后的两行输出。
  const keyboard = page.locator('[data-global-screen] textarea:focus')
  assert(await keyboard.evaluate(input => input.matches('[data-terminal-input]')))
  await keyboard.dispatchEvent('dsh-terminal-select-all', { bubbles: false })
  await page.keyboard.press('Control+c')
  const selection = await page.evaluate(() => navigator.clipboard.readText())
  assert.match(selection, controls)

  await page.locator('[data-global-screen] .xterm-screen').click()
  await page.locator('[data-global-screen] .xterm-selection > div').first().waitFor({ state: 'detached' })
  await page.evaluate(() => navigator.clipboard.writeText(''))
  assert(await page.evaluate(() => {
    const target = document.activeElement
    return target.matches('[data-terminal-input]') && target.dispatchEvent(new Event('dsh-terminal-select-all'))
  }))
  await page.keyboard.press('Control+c')
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), selection)

  await command("printf 'Dgt%s/file.txt\\n' Clipboard")
  const line = await screen().locator(':scope > div').filter({ hasText: /^DgtClipboard\/file\.txt\s*$/u }).boundingBox()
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
    // Firefox 会忽略合成 ClipboardEvent 构造参数中的 clipboardData。
    const event = new ClipboardEvent('paste', { bubbles: true, composed: true })
    Object.defineProperty(event, 'clipboardData', { value: clipboardData })
    input.dispatchEvent(event)
  })
  await page.keyboard.insertText("'")
  await page.keyboard.press('Enter')
  await output(/paste<DgtClipboard_menu>/)
  assert(await rows.evaluate(node => node.isConnected), '取消粘贴行不应重载终端')
  console.log('Ctrl+A 和 Ctrl+/ 透传、终端全选、选区复制、连续粘贴和无选区取消输入通过')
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

/** 从可见标题起拖。Firefox 点击按钮的空白部分不会触发外层可拖动标签的 dragstart。 */
async function dragTab(from, to) {
  await from.locator('span').dragTo(to)
}

async function checkTab(panel, number, title) {
  const row = panel.locator('.dgt-item').nth(number - 1)
  await row.getByRole('tab', { name: title, exact: true }).waitFor()
  assert.equal(await row.getByRole('tab').textContent(), title)
  assert.equal(await row.getByRole('button', { name: '关闭终端 ' + number }).textContent(), String(number))
}

async function checkToggleIcon(panel, expanded) {
  const toggle = panel.getByRole('button', { name: expanded ? /^收起终端/ : /^展开终端/ })
  const icon = toggle.locator('svg')
  await icon.waitFor()
  const box = await icon.boundingBox()
  assert(box && box.width > 0 && box.height > 0)
  assert(!/[⌃⌄]/u.test(await toggle.textContent()))
  return icon.evaluate(node => node.innerHTML)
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
  // 浏览器也使用隔离 HOME，保留系统在用户目录安装的中文字体。
  await symlink(join(process.env.XDG_DATA_HOME ?? join(process.env.HOME, '.local/share'), 'fonts'), join(home, '.fonts'))
  await writeFile(join(home, '.zshrc'), '')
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
  const plugins = new Map([[pkg.name, pack]])
  if (syncPack) plugins.set('dsh-terminal-sync', resolve(syncPack))
  // DSH 按 ctime 热重载客户端。并行测试共用 pnpm 缓存时，其他安装增删硬链接也会改变 ctime。
  for (const archive of plugins.values()) {
    await promisify(execFile)(dsh, ['plugin', '--profile', 'web', 'add', archive,
      '--package-import-method', 'copy', '--store-dir', join(runtime, 'pnpm-store')], { env, timeout: 120000 })
  }
  await writeFile(fixture, JSON.stringify(settings))
  await writeFile(join(home, 'profiles/web/cordis.patch.yml'), [...plugins.keys()].map(id =>
    '- id: ' + id + '\n  config:\n    settingsPath: ' + JSON.stringify(fixture) + '\n').join(''))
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
  browser = edge?.browser ?? await (process.env.FIREFOX_BIN ? firefox : chromium).launch({
    // 无头 Firefox 可能报告没有指针，DSH 会隐藏收起项目的悬停操作。桌面测试用精确指针和悬停。
    firefoxUserPrefs: { 'dom.events.testing.asyncClipboard': true, 'ui.primaryPointerCapabilities': 6, 'ui.allPointerCapabilities': 6 },
    executablePath: process.env.FIREFOX_BIN || process.env.CHROMIUM_BIN, env: { ...env, TMPDIR: runtime },
  })
  console.log(browser.browserType().name(), browser.version(), [...plugins.keys()].join(' + '))
  await checkWeb(url, origin)
} catch (error) {
  console.error(logs.slice(-28).join('\n').slice(-3800))
  if (page && !page.isClosed()) {
    console.error((await page.locator('body').innerText()).slice(-1000))
    console.error((await screen().allTextContents()).join('').slice(-1000))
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

async function checkWeb(url, origin) {
  const mobile = process.argv.includes('--mobile')
  const context = await browser.newContext({ locale: 'en-US', ...(mobile ? phone : { viewport: { width: 1450, height: 940 } }) })
  page = await context.newPage()
  page.setDefaultTimeout(11000)
  page.on('pageerror', e => logs.push(e.stack))
  page.on('console', m => { if (['warning', 'error'].includes(m.type())) logs.push(m.text()) })
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await page.goto(url)
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  if (mobile) return checkMobile(page, command, checkIme, checkToggleIcon)
  const panel = page.locator('.dgt')
  const trigger = () => page.locator('[data-dgt-trigger]')
  const tabs = panel.getByRole('tab')
  const active = panel.locator('[role=tab][aria-selected=true]')
  const sidebar = page.locator('[data-slot="sidebar"]').locator('..')
  await page.locator('[data-dgt-trigger="float"]:not([disabled])').waitFor()
  assert.equal(await panel.evaluate(el => el.getBoundingClientRect().height), 0, '桌面收起态不应额外占用高度')
  assert.equal(await page.getByRole('button', { name: '快捷键', exact: true }).count(), 0)
  const collapsedIcon = await checkToggleIcon(page, false)
  await trigger().click({ button: 'right' })
  await page.getByRole('menuitem', { name: '新建 ArchWSL' }).waitFor()
  await page.getByRole('menuitem', { name: '终端设置' }).click()
  // DSH 只在 Web Windows 注册 Ctrl+Alt+N，Linux 下这个组合仍由同步的配置提供。
  const windows = await page.evaluate(() => navigator.platform.startsWith('Win'))
  await page.getByRole('dialog').getByText(windows ? 'Ctrl+Alt+N · DSH 已占用' : 'Ctrl+Alt+N · ArchWSL').waitFor()
  await page.getByRole('dialog').getByText('Ctrl+Alt+T · ArchWSL').waitFor()
  await page.getByRole('dialog').getByText('取消', { exact: true }).click()
  const alpha = await openProject('Alpha')
  await page.locator('.dgt [data-dgt-trigger="corner"]').waitFor()
  assert.equal(await panel.evaluate(el => el.getBoundingClientRect().height), 0, '桌面收起态仍应零高度占位')
  assert(await page.evaluate(() => {
    const main = document.querySelector('[data-slot="main"]').parentElement
    const button = main.querySelector('.dgt [data-dgt-trigger="corner"]')
    const dock = main.querySelector('[data-composer-dock]')
    if (!button || !dock) return false
    const mainBox = main.getBoundingClientRect()
    const box = button.getBoundingClientRect()
    const dockBox = dock.getBoundingClientRect()
    return Math.abs(box.left - mainBox.left - 8) <= 2
      && Math.abs(box.bottom - (mainBox.bottom - 4)) <= 2
      && box.right + 10 <= dockBox.left
  }), '宽屏下收起入口应左对齐于主栏左下角、与底栏齐平且不侵入底栏')
  // 模拟窄屏或超长统计条逼近左下角时，自动退入底栏防重叠；放宽后自动回到左下角。
  await page.evaluate(() => {
    const dock = document.querySelector('[data-composer-dock]')
    const probe = document.createElement('span')
    probe.dataset.dgtWidthProbe = ''
    probe.style.cssText = 'display:inline-block;width:1100px;height:18px;flex:none'
    dock.append(probe)
  })
  await page.locator('[data-composer-dock] [data-dgt-trigger="dock"]').waitFor()
  await page.evaluate(() => document.querySelector('[data-dgt-width-probe]')?.remove())
  await page.locator('.dgt [data-dgt-trigger="corner"]').waitFor()
  if (await page.getByText('Plugins', { exact: true }).count()) {
    await page.getByText('Plugins', { exact: true }).first().click()
    await page.locator('[data-dgt-trigger="float"]').waitFor()
    await page.locator('[data-plugin-package="dsh-global-terminal"] button').first().click()
    const detail = page.locator('[data-plugin-detail="dsh-global-terminal"]')
    await detail.locator('.dgt-plugin-settings').waitFor()
    const mirror = await browser.newPage({ locale: 'en-US' })
    await mirror.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    await mirror.addInitScript(() => localStorage.setItem('dsh-global-terminal.layout',
      JSON.stringify({ position: 'right', keys: { toggle: 'ctrl+alt+7' } })))
    await mirror.goto(url)
    const positionOnMirror = position => mirror.locator('.dgt[data-position="' + position + '"]').waitFor({ state: 'attached' })
    await positionOnMirror('top')
    await detail.getByRole('combobox', { name: '标签栏位置' }).selectOption('bottom')
    const toggleKey = detail.getByLabel('展开、聚焦或收起终端')
    const originalKey = await toggleKey.inputValue()
    await toggleKey.fill('alt+8')
    await detail.getByRole('button', { name: '保存' }).click()
    await detail.getByText('已保存').waitFor()
    await positionOnMirror('bottom')
    await mirror.locator('[data-dgt-trigger][title*="Alt+8"]').waitFor()
    assert.equal(await panel.getAttribute('data-position'), 'bottom')
    await toggleKey.fill(originalKey)
    await detail.getByRole('combobox', { name: '标签栏位置' }).selectOption('top')
    await detail.getByRole('button', { name: '保存' }).click()
    await page.locator('.dgt[data-position="top"]').waitFor({ state: 'attached' })
    await positionOnMirror('top')
    await mirror.close()
    await page.bringToFront()
    await page.getByRole('tree').locator('[data-row-key="session:' + alpha + '"]').click()
    await page.locator('.dgt [data-dgt-trigger="corner"]').waitFor()
  }
  console.log('桌面收起态左下角左对齐、窄屏自动退回底栏、非聊天页回退、右键菜单与插件设置页通过')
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
  await checkChatShortcuts()
  await page.keyboard.press('Alt+Backquote')
  await checkTab(panel, 1, 'alpha')
  assert.notEqual(await checkToggleIcon(panel, true), collapsedIcon)
  await checkChatShortcuts()
  await refocusFrom(chatInput())
  assert.deepEqual(await sidebar.boundingBox(), sidebarBox)
  const main = await page.locator('[data-slot="main"]').locator('..').boundingBox()
  const expanded = await panel.boundingBox()
  assert(expanded.x >= sidebarBox.x + sidebarBox.width && expanded.width === main.width)
  assert.equal(expanded.y + expanded.height, main.y + main.height)
  await checkScroll()
  await checkTerminals(page, Boolean(syncPack))
  await checkInput()
  assert.match(await screen().evaluate(rows => getComputedStyle(rows).fontFamily), /^"WSL Fixture", "中文 Fixture",/)
  await checkSidebarResize()
  await command('export PROBE=177; echo "PID=$$ val=$PROBE"; pwd')
  await output(/PID=\d+ val=177/)
  const pid = /PID=(\d+) val=177/u.exec(await screen().textContent())[1]
  assert((await screen().textContent()).includes(a), '未在 Alpha 目录启动 WSL')
  console.log('WSL 已启动，PID', pid)
  await checkPalette()
  await checkIntenseText()
  await checkChineseSelection(page, command)
  await checkClipboard()
  await command('sleep 3 && echo "done=$$"')
  await panel.getByRole('tab', { name: /sleep 3 && echo "done=\$\$"/ }).waitFor()
  await rename(active, 'alpha', '编译')
  await panel.getByRole('tab', { name: /编译/ }).waitFor()
  assert((await active.getAttribute('title')).includes('编译\nWSL\n' + a))
  await refocusFrom(panel.locator('select'))
  await reopen()
  await output(new RegExp('done=' + pid))
  assert.equal(await tabs.count(), 1)
  await rename(active, '编译', '不保存', 'Escape')
  assert.match(await active.textContent(), /编译/)
  await rename(active, '编译', '')
  await checkTab(panel, 1, 'alpha')
  console.log('快捷键自动创建、侧栏全高、命令标题、改名和清空恢复通过')
  const beta = await openProject('Beta')
  await status(a, '空闲')
  await refocusFrom(chatInput())
  assert.equal(await tabs.count(), 1, '失焦后聚焦原终端不应按新项目创建标签')
  await reopen()
  assert.equal(await tabs.count(), 2, '沿用原标签及重新聚焦不应建立关联，主动展开时仍需新建')
  await command('mkdir 子目录 && cd 子目录')
  await status(b + '/子目录', '空闲')
  await checkTab(panel, 2, '子目录')
  await rename(active, '子目录', 'Beta 编译')
  await active.getByText('Beta 编译').waitFor()
  await panel.locator('.xterm-screen').click()
  await command('sleep 120')
  await status(b + '/子目录', '忙碌')
  await switchSession(alpha, a)
  const secondBeta = await openProject('Beta')
  await refocusFrom(chatInput())
  await reopen()
  await output(new RegExp('done=' + pid))
  assert.equal(await tabs.count(), 2, '项目内全部忙时保留原标签')
  await switchSession(beta, b + '/子目录', '忙碌')
  await page.keyboard.press('Alt+1')
  await checkTab(panel, 3, 'beta')
  await status('\\beta', '空闲')
  assert.match(await screen().evaluate(rows => getComputedStyle(rows).fontFamily), /^"PowerShell Fixture",/)
  if (browser.browserType().name() === 'chromium') await context.grantPermissions(['clipboard-write'], { origin })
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
  // 第二个 Beta 会话之前只沿用了 Alpha 标签。现在多了空闲的 PowerShell，应当重新匹配。
  await switchSession(alpha, a)
  await switchSession(secondBeta, '\\beta')
  await output(/PSOK42/)
  await switchSession(beta, b + '/子目录', '忙碌')
  await switchSession(secondBeta, '\\beta')
  await refocusFrom(chatInput())
  await command('Set-Location -LiteralPath ..\\alpha')
  await status('\\alpha', '空闲')
  await checkTab(panel, 3, 'alpha')
  await switchSession(beta, b + '/子目录', '忙碌')
  await refocusFrom(chatInput())
  await page.keyboard.press('Control+c')
  await status(b + '/子目录', '空闲')
  await switchSession(secondBeta, '\\alpha')
  console.log('同项目会话分别恢复忙碌终端和已改目录的终端，未匹配时不关联，不抢焦点')
  await panel.locator('[aria-expanded=true]').click()
  await openProject('Beta')
  await trigger().click()
  await focused()
  assert.equal(await active.textContent(), 'Beta 编译')
  await command('exit')
  await tabs.nth(2).waitFor({ state: 'detached' })
  await tabs.last().click()
  await command('Set-Location -LiteralPath ..\\beta')
  await status('\\beta', '空闲')
  await switchSession(alpha, a)
  await switchSession(beta, '\\beta')
  console.log('收起切换不展开，主动展开按实际目录匹配，关联的终端退出后可重新匹配')
  await checkTab(panel, 1, 'alpha')
  await checkTab(panel, 2, 'beta')
  assert.equal(await tabs.locator('svg').count(), 0)
  await checkBadges(panel)
  assert.equal(await panel.getByText('快捷键', { exact: true }).count(), 0)
  await panel.getByRole('button', { name: '终端设置' }).waitFor()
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
    await page.locator('.dgt[data-position="' + side + '"]').waitFor()
    await focused()
    assert.equal(await active.textContent(), before)
    await page.keyboard.press('Alt+' + key)
    await page.waitForFunction(text => document.querySelector('.dgt [aria-selected="true"]')?.textContent !== text, before)
    await focused()
    const tab = await tabs.first().boundingBox()
    const body = await panel.locator('.dgt-pane').boundingBox()
    assert({ left: tab.x < body.x, right: tab.x > body.x, top: tab.y < body.y, bottom: tab.y > body.y }[side])
    assert.notEqual(await checkToggleIcon(panel, true), collapsedIcon)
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
      await dragTab(tabs.first(), tabs.last())
      await checkTab(panel, 1, first)
    }
  }
  await page.keyboard.press('Alt+ArrowLeft')
  await output(new RegExp('done=' + pid))
  await command('sleep 2; echo "after=$$:$PROBE"')
  await page.reload()
  await output(new RegExp('after=' + pid + ':177'))
  await panel.locator('.xterm-screen').click()
  await reopen()
  await output(new RegExp('after=' + pid + ':177'))
  await command('echo "resumed=$$:$PROBE"')
  await output(new RegExp('resumed=' + pid + ':177'))
  console.log('四边布局、四向切换、刷新后后台输出和原进程输入通过')
  settings.profiles.list[1].background = '#112233'
  settings.wordDelimiters = '_'
  settings.keybindings.push({ keys: 'alt+q', id: 'default' })
  await writeFile(fixture, JSON.stringify(settings))
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-global-screen]')
    return node && getComputedStyle(node).backgroundColor === 'rgb(17, 34, 51)'
  })
  // 去掉默认的路径分隔符，双击应跨过斜杠和点，在下划线处停下。
  await command("printf 'src/file.txt_suffix\\n'")
  const path = await screen().locator(':scope > div').filter({ hasText: /^src\/file\.txt_suffix\s*$/u }).boundingBox()
  await page.mouse.dblclick(path.x + 10, path.y + path.height / 2)
  assert.equal(await copySelection(page.locator('[data-global-screen]')), 'src/file.txt')
  await panel.locator('.xterm-screen').click()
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
  for (const owner of [page, other]) await owner.locator('.dgt[data-position="right"]').waitFor()
  await dragTab(tabs.first(), tabs.last())
  await checkTab(other.locator('.dgt'), 2, '跨窗口名称')
  await dragTab(tabs.last(), tabs.first())
  await checkTab(other.locator('.dgt'), 1, '跨窗口名称')
  await other.close()
  await panel.locator('[aria-expanded=true]').click()
  await trigger().click()
  await status(a, '空闲')
  assert.equal(await active.textContent(), '跨窗口名称')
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
  await page.getByRole('button', { name: '展开终端', exact: true }).waitFor()
  await trigger().click({ button: 'right' })
  await page.getByRole('menuitem', { name: '新建 ArchWSL' }).click()
  await checkTab(empty, 1, 'beta')
  await empty.getByRole('button', { name: '终端设置' }).click()
  const dialog = page.getByRole('dialog', { name: '终端设置' })
  await dialog.getByRole('combobox').selectOption('top')
  await dialog.getByRole('textbox').first().fill('')
  await dialog.getByRole('button', { name: '取消' }).click()
  await empty.locator('.xterm-screen').click()
  await command('exit 7')
  await page.getByRole('button', { name: '展开终端', exact: true }).waitFor()
  console.log('最后一个终端主动退出或手动关闭后自动收起')
  await openProject('WinDrive')
  await trigger().click()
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
}

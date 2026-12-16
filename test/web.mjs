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
    { guid: '{arch}', name: 'ArchWSL', source: 'Windows.Terminal.Wsl', startingDirectory: b, background: '#454545' },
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
async function command(text) {
  await focused()
  await page.keyboard.insertText(text)
  await page.keyboard.press('Enter')
}
async function output(pattern) {
  await page.waitForFunction(source => new RegExp(source).test(document.querySelector('[data-global-screen] .xterm-rows')?.textContent), pattern.source)
}

try {
  await Promise.all([tmp, a, b, join(home, 'storages')].map(path => mkdir(path)))
  await writeFile(join(home, ".zshrc"), "")
  const now = new Date().toISOString()
  const workspaces = Object.fromEntries([['Alpha', a], ['Beta', b]].map(([title, path]) =>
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
  await panel.getByRole('button', { name: 'ArchWSL' }).waitFor()
  await panel.getByText('快捷键', { exact: true }).click()
  await page.getByRole('dialog').getByText('Ctrl+Alt+N · DSH 已占用').waitFor()
  await page.getByRole('dialog').getByText('Ctrl+Alt+T · ArchWSL').waitFor()
  await page.getByRole('dialog').getByText('取消', { exact: true }).click()
  await openProject('Alpha')
  await page.keyboard.press('Alt+2')
  await command('export PROBE=177; echo "PID=$$ val=$PROBE"; pwd')
  await output(/PID=\d+ val=177/)
  const pid = /PID=(\d+) val=177/u.exec(await screen().textContent())[1]
  assert((await screen().textContent()).includes(a), '未在 Alpha 目录启动 WSL')
  console.log('WSL 已启动，PID', pid)
  await openProject('Beta')
  await page.keyboard.press('Alt+1')
  await panel.getByRole('tab', { name: /PowerShell/ }).waitFor()
  await command('Write-Output ("PSOK" + (40+2)); (Get-Location).Path')
  await output(/PSOK42/)
  await output(/\\beta/)
  console.log('PowerShell 从 Beta 项目启动')
  for (const [side, key] of [['left', 'ArrowUp'], ['bottom', 'ArrowRight'], ['right', 'ArrowLeft'], ['top', 'ArrowDown']]) {
    await panel.locator('select').selectOption(side)
    const item = panel.locator('[aria-selected="true"]')
    const before = await item.textContent()
    await panel.locator('.xterm-screen').click()
    await page.keyboard.press('Alt+' + key)
    await page.waitForFunction(text => document.querySelector('.dgt [aria-selected="true"]')?.textContent !== text, before)
    await focused()
    const tabs = await panel.locator('.dgt-tabs').boundingBox()
    const body = await panel.locator('.dgt-pane').boundingBox()
    assert({ left: tabs.x < body.x, right: tabs.x > body.x, top: tabs.y < body.y, bottom: tabs.y > body.y }[side])
  }
  await page.keyboard.press('Alt+ArrowLeft')
  await output(/val=177/)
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
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-global-screen]')).backgroundColor === 'rgb(17, 34, 51)')
  await page.keyboard.press('Alt+q')
  await panel.getByRole('tab', { name: /3 · ArchWSL/ }).waitFor()
  await command('echo "hot=$$"')
  await output(/hot=\d+/)
  assert(!(await screen().textContent()).includes('hot=' + pid))
  await panel.getByRole('button', { name: '关闭终端 3' }).click()
  await output(new RegExp('resumed=' + pid + ':177'))
  console.log('匿名连接被拒、DSH 冲突避让、Windows Terminal 配色及快捷键热更新通过')
  const other = await context.newPage()
  other.setDefaultTimeout(12000)
  await other.goto(page.url())
  await other.waitForFunction(() => document.querySelector('[data-global-screen]')?.textContent.includes('val=177'))
  await panel.getByRole('button', { name: '接管输入' }).click()
  await command('echo "owner=$$"')
  await output(new RegExp('owner=' + pid))
  await other.close()
  await panel.locator('[aria-expanded=true]').click()
  await panel.locator('[aria-expanded=false]').click()
  await output(new RegExp('owner=' + pid))
  console.log('多窗口共享、接管输入、收起再展开通过')
  await panel.getByRole('button', { name: '关闭终端 2' }).click()
  await panel.getByRole('tab', { name: /PowerShell/ }).waitFor({ state: 'detached' })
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
  await stop()
  assert.throws(() => process.kill(Number(pid), 0), { code: 'ESRCH' })
  console.log('DSH 退出后清理进程通过')
} catch (error) {
  console.error(logs.slice(-28).join('\n').slice(-3800))
  if (page && !page.isClosed()) {
    console.error((await page.locator('body').innerText()).slice(-1000))
    await page.screenshot({ path: join(runtime, 'failure.png') })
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

import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

export const phone = {
  hasTouch: true, isMobile: true, deviceScaleFactor: 2, viewport: { width: 390, height: 844 },
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
}

/** 用真实触摸序列覆盖浏览器手势仲裁、隐式指针捕获和长按，避免 click() 跳过这些行为。 */
async function gesture(cdp, target, dx, dy, hold = 0) {
  const rect = await target.boundingBox()
  const point = t => ({ x: rect.x + rect.width / 2 + dx * t, y: rect.y + rect.height / 2 + dy * t })
  const send = (type, ...touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  await send('touchStart', point(0))
  if (dx || dy) {
    for (let i = 1; i <= 10; i++) await send('touchMove', point(i / 10))
  }
  if (hold) await delay(hold)
  await send('touchEnd')
}

async function checkSize(page, width, height) {
  await page.setViewportSize({ width, height })
  // bottom: 0 在视口缩放时立即生效，面板宽度需等主栏的 ResizeObserver。
  await page.waitForFunction(() => {
    const rect = document.querySelector('.dgt').getBoundingClientRect()
    return Math.abs(rect.bottom - innerHeight) < 1 && Math.abs(rect.width - innerWidth) < 1
  })
  const sizes = await page.locator('.dgt-keys button').evaluateAll(buttons => buttons.map(el => {
    const { x, y, width, height } = el.getBoundingClientRect()
    return { y, width, height, reachable: el.contains(document.elementFromPoint(x + width / 2, y + height / 2)) }
  }))
  assert.equal(sizes.length, 7)
  assert(sizes.every(s => s.reachable && s.y === sizes[0].y && s.height >= 44 && s.width >= 40), JSON.stringify(sizes))
  assert.equal(await page.locator('.dgt-bar').evaluate(el => el.clientHeight), 44)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
}

/** 检查实际绘制分隔符的字体，系统字体也可能含有这些符号。 */
async function checkSymbols(cdp) {
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  await cdp.send('DOM.getDocument')
  const { result } = await cdp.send('Runtime.evaluate', {
    expression: '[...document.querySelector("[data-global-screen]").shadowRoot.querySelectorAll(".xterm-rows span")].find(s => s.textContent.includes("\\ue0b0"))',
  })
  const { nodeId } = await cdp.send('DOM.requestNode', { objectId: result.objectId })
  const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
  assert(fonts.some(font => font.isCustomFont && font.familyName === 'PowerlineSymbols' && font.glyphCount === 4), JSON.stringify(fonts))
}

export async function checkMobile(page, command, checkIme, checkToggleIcon) {
  const cdp = await page.context().newCDPSession(page)
  const panel = page.locator('.dgt')
  const rows = panel.locator('.xterm-rows')
  const tabs = panel.getByRole('tab')
  const keyboard = panel.locator('textarea:focus:not([readonly])')
  const ready = () => keyboard.waitFor({ state: 'attached' })
  const output = pattern => rows.filter({ hasText: pattern }).waitFor()
  const key = name => panel.locator('.dgt-keys').getByRole('button', { name, exact: true })
  const collapsedIcon = await checkToggleIcon(panel, false)
  await panel.getByRole('button', { name: '展开终端' }).tap()
  assert.notEqual(await checkToggleIcon(panel, true), collapsedIcon)
  await ready()
  await command("touch MobileFile.txt; printf '\\uE0B0\\uE0B1\\uE0B2\\uE0B3\\n'")
  await output(/\ue0b0\ue0b1\ue0b2\ue0b3/u)
  await checkSymbols(cdp)
  for (const [w, h] of [[390, 844], [320, 380], [360, 440]]) await checkSize(page, w, h)
  const height = (await panel.boundingBox()).height
  // 普通浏览器可能只改变视觉视口并平移页面，布局视口仍为 440px。
  await page.evaluate(() => {
    Object.defineProperties(visualViewport, {
      height: { configurable: true, value: 265 },
      offsetTop: { configurable: true, value: 32 },
    })
    visualViewport.dispatchEvent(new Event('resize'))
  })
  const clipped = await panel.boundingBox()
  assert.equal(clipped.y, 32)
  assert.equal(clipped.height, 265)
  await page.evaluate(() => {
    delete visualViewport.height
    delete visualViewport.offsetTop
    visualViewport.dispatchEvent(new Event('scroll'))
  })
  assert.equal((await panel.boundingBox()).height, height)
  await panel.getByRole('button', { name: '最大化终端' }).tap()
  assert.equal((await panel.boundingBox()).height, 440)
  await panel.getByRole('button', { name: '还原终端' }).tap()
  assert.equal((await panel.boundingBox()).height, height)
  await ready()
  console.log('竖屏短视口、七个按键命中区域、最大化和 Powerline 字形通过')

  await page.keyboard.type('echo MobileF')
  // 第二个窗口接管后，手机上的首次触摸必须能同时接管和补全。
  const other = await page.context().newPage()
  await other.goto(page.url())
  await other.locator('[data-global-screen] .xterm-screen').tap()
  await panel.locator('textarea[readonly]').waitFor({ state: 'attached' })
  await page.bringToFront()
  await key('Tab').tap()
  await output(/echo MobileFile.txt/)
  await other.locator('[data-global-screen] textarea[readonly]').waitFor({ state: 'attached' })
  await other.close()
  await key('向左').tap()
  await page.keyboard.type('X')
  await key('向右').tap()
  await page.keyboard.type('Y')
  await page.keyboard.press('Enter')
  await output(/MobileFile\.txXtY/)
  await key('向上').tap()
  await page.waitForFunction(() => document.querySelector('[data-global-screen]').shadowRoot.querySelector('.xterm-rows')
    .textContent.split('echo MobileFile.txXtY').length === 3)
  await key('向下').tap()
  await checkIme(async () => {
    await key('Ctrl+C').tap()
    await ready()
  })
  await command("printf 'Scroll%04d\\n' {1..150}")
  await output(/Scroll0150/)
  await gesture(cdp, rows, 0, 80)
  await rows.filter({ hasText: /Scroll0150/ }).waitFor({ state: 'hidden' })
  await gesture(cdp, rows, 0, -86)
  await output(/Scroll0150/)
  console.log('补全、光标编辑、历史、中文组词保护和单指回滚通过')

  // 前台应用切换到 DECCKM 并逐字节读入，确认每个键只发送一次，且方向键跟随应用模式。
  await command("printf '\\033[?1h'; stty raw -echo; echo Ready; dd bs=1 count=7 2>/dev/null | od -An -tx1; stty sane; printf '\\033[?1l'")
  await output(/Ready\s*$/)
  await key('向左').tap()
  await key('向右').tap()
  await key('Esc').tap()
  await output(/1b 4f 44 1b 4f 43 1b/)
  await page.keyboard.type('echo 123456789')
  await gesture(cdp, key('向左'), 0, 0, 550)
  await page.keyboard.type('X')
  await delay(200)
  await page.keyboard.type('Y')
  await page.keyboard.press('Enter')
  await output(/123\d*XY\d{2,6}/)
  await command('sleep 60')
  await tabs.filter({ hasText: 'sleep 60' }).waitFor()
  await key('Ctrl+C').tap()
  await tabs.filter({ hasText: 'sleep 60' }).waitFor({ state: 'detached' })
  await command("echo 'First-terminal'")
  console.log('应用光标模式、Esc、长按连发和 Ctrl+C 中断通过')

  for (let n = 2; n <= 4; n++) {
    await panel.getByRole('button', { name: '新建终端' }).tap()
    await page.getByRole('menuitem', { name: 'ArchWSL' }).tap()
    await tabs.nth(n - 1).waitFor()
    await ready()
  }
  await checkSize(page, 320, 420)
  const list = panel.getByRole('tablist')
  await page.waitForFunction(() => {
    const list = document.querySelector('.dgt-tabs')
    const bounds = list.getBoundingClientRect()
    const current = list.querySelector('[aria-selected=true]').getBoundingClientRect()
    return current.left >= bounds.left - 1 && current.right <= bounds.right + 1
  })
  const previous = await list.evaluate(el => el.scrollLeft)
  await gesture(cdp, list, 58, 0, 580)
  assert(await list.evaluate(el => el.scrollLeft) < previous)
  assert.equal(await page.getByRole('dialog').count(), 0)
  await tabs.first().locator('.dgt-badge').tap()
  await output(/First-terminal/)
  assert.equal(await tabs.count(), 4)
  await gesture(cdp, tabs.first(), 0, 0, 600)
  const dialog = page.getByRole('dialog', { name: '终端操作' })
  await dialog.getByRole('button', { name: '重命名' }).tap()
  await panel.locator('.dgt-title').fill('手机终端')
  await panel.locator('.dgt-title').press('Enter')
  const renamed = panel.getByRole('tab', { name: '手机终端' })
  await renamed.waitFor()
  await gesture(cdp, renamed, 0, 0, 600)
  await dialog.getByRole('button', { name: '关闭终端' }).tap()
  await renamed.waitFor({ state: 'detached' })
  assert.equal(await tabs.count(), 3)
  console.log('单行多标签、横滑取消长按、编号选择、长按重命名和关闭通过')

  // 空白首页和已有会话的主栏高度分配不同，覆盖两者，收起时不得留下浮层。
  await panel.getByRole('button', { name: /收起终端/ }).tap()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-slot="main"] [contenteditable="true"]:visible').first().fill('mobile')
  await page.getByRole('button', { name: 'Send message', exact: true }).tap()
  await page.locator('[data-chat-flow]:visible').getByText('Local fixture ready.', { exact: true }).first().waitFor()
  await panel.getByRole('button', { name: /展开终端/ }).tap()
  await ready()
  await checkSize(page, 360, 440)
  console.log('已有会话恢复终端和短屏布局通过')
}

import assert from 'node:assert/strict'

/** 首次打开的两个终端各自从第一个渲染器开始。直接检查 PTY 输出色块，避免只验证主题配置。 */
export async function checkTerminals(page, synced) {
  const bottom = page.locator('[data-global-screen]')
  const side = page.locator('[data-sidebar-terminal]')
  const grid = await bottom.locator('.xterm-screen').elementHandle()
  const original = await grid.evaluate(node => node.clientWidth)
  const open = page.getByRole('button', { name: 'Open right sidebar', exact: true })
  if (await open.isVisible()) await open.click()
  await page.getByRole('button', { name: /^New terminal/ }).first().click()
  await side.locator('textarea:not([readonly])').waitFor({ state: 'attached' })

  const run = async (screen, text) => {
    await screen.locator('.xterm-screen').click()
    await page.keyboard.type("printf '" + text + "\\n'")
    await page.keyboard.press('Enter')
  }
  const sample = (screen, text) => screen.locator('.xterm-rows span').filter({ hasText: new RegExp('^' + text + '$') })
  const background = node => node.evaluate(el => getComputedStyle(el).backgroundColor)
  const bottomRed = 'rgb(197, 15, 31)'
  const sideRed = synced ? bottomRed : 'rgb(204, 0, 0)'
  const bottomSample = sample(bottom, 'GlobalRed')
  const sideSample = sample(side, 'SidebarRed')
  await run(side, '\\033[41mSidebarRed\\033[0m')
  await sideSample.waitFor()
  await run(bottom, '\\033[41mGlobalRed\\033[0m')
  await bottomSample.waitFor()
  const sideSurface = await background(side.locator('.xterm').locator('..'))
  if (synced) assert.equal(sideSurface, 'rgb(69, 69, 69)')
  assert.equal(await background(bottom.locator('.xterm-viewport')), 'rgba(0, 0, 0, 0)')
  const colors = async () => ({
    viewport: await background(side.locator('.xterm-viewport')),
    bottomSurface: await background(bottom.locator('.xterm-scrollable-element')),
    sideSurface: await background(side.locator('.xterm-scrollable-element')),
    bottom: await background(bottomSample), side: await background(sideSample),
  })
  const initial = await colors()
  await run(bottom, '\\033]4;1;#234567\\007\\033]11;#112244\\007GlobalSet')
  await sample(bottom, 'GlobalSet').waitFor()
  const changed = await colors()
  assert.deepEqual(initial, { viewport: sideSurface, bottomSurface: 'rgb(69, 69, 69)', sideSurface, bottom: bottomRed, side: sideRed })
  assert.deepEqual(changed, { ...initial, bottom: 'rgb(35, 69, 103)', bottomSurface: 'rgb(17, 34, 68)' })
  await run(side, '\\033]4;1;#abcdef\\007SidebarSet')
  await sample(side, 'SidebarSet').waitFor()
  assert.deepEqual(await colors(), { ...changed, side: 'rgb(171, 205, 239)' })
  await run(bottom, '\\033]104;1\\007\\033]111;\\007GlobalReset')
  await sample(bottom, 'GlobalReset').waitFor()
  assert.deepEqual(await colors(), { ...initial, side: 'rgb(171, 205, 239)' })
  await run(side, '\\033]104;1\\007SidebarReset')
  await sample(side, 'SidebarReset').waitFor()
  assert.deepEqual(await colors(), initial)
  assert.doesNotMatch(await side.locator('.xterm-rows').textContent(), /GlobalRed|GlobalSet|GlobalReset/)
  assert.doesNotMatch(await bottom.locator('.xterm-rows').textContent(), /SidebarRed|SidebarSet|SidebarReset/)
  await page.getByRole('button', { name: 'Collapse right sidebar', exact: true }).click()
  await bottom.locator('.xterm-screen').click()
  // 后续连续拖动测试需要在侧栏收起、PTY 已恢复原列宽后记录基线。
  await page.waitForFunction(([node, width]) => node.clientWidth === width, [grid, original])
  await grid.dispose()
  console.log('底栏与侧栏同时打开，背景、ANSI 改色及复位、首键和独立输入通过')
}

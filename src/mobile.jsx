import { useLayoutEffect, useState } from 'react'
import { Button, Menu, IconPlusOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { ShellIcon } from './tabs.jsx'
import symbols from '../assets/PowerlineSymbols.otf'

/** 只在手机端注册一次。加载完成后再加入 xterm 的字体列表，避免缓存缺字时的宽度。 */
export function usePowerline(mobile) {
  const [family, setFamily] = useState()
  useLayoutEffect(() => {
    if (!mobile) return
    const face = new FontFace('DgtPowerline', symbols, { unicodeRange: 'U+E0A0-E0A2,U+E0B0-E0B3' })
    document.fonts.add(face)
    face.loaded.then(() => setFamily(face.family), error => console.warn('PowerlineSymbols', error))
    return () => { document.fonts.delete(face) }
  }, [mobile])
  return family
}

/** 取主栏与可见视口的交集。浏览器可能只缩小视觉视口，WebView 也可能已经缩小整个页面。 */
export function useMobileViewport(root, active) {
  useLayoutEffect(() => {
    if (!active) return
    const panel = root.current
    const main = panel.parentElement
    const viewport = window.visualViewport
    function update() {
      const bounds = main.getBoundingClientRect()
      const top = viewport?.offsetTop ?? 0
      const bottom = Math.min(bounds.bottom, top + (viewport?.height ?? window.innerHeight))
      panel.style.left = bounds.left + 'px'
      panel.style.width = bounds.width + 'px'
      panel.style.bottom = window.innerHeight - bottom + 'px'
      panel.style.setProperty('--dgt-visible', bottom - Math.max(top, bounds.top) + 'px')
    }
    const observer = new ResizeObserver(update)
    observer.observe(main)
    viewport?.addEventListener('resize', update)
    viewport?.addEventListener('scroll', update)
    update()
    return () => {
      observer.disconnect()
      viewport?.removeEventListener('resize', update)
      viewport?.removeEventListener('scroll', update)
      for (const name of ['left', 'width', 'bottom', '--dgt-visible']) panel.style.removeProperty(name)
    }
  }, [root, active])
}

/** 把两种 shell 放进同一个新建菜单，给竖屏的横滑标签留出空间。 */
export function NewTerminalMenu({ choices, disabled, create }) {
  const [open, setOpen] = useState(false)
  return <Menu open={open} onClose={() => setOpen(false)} align="end" portal
    anchor={<Button aria-haspopup="menu" aria-expanded={open} aria-label="新建终端"
      disabled={disabled} onClick={() => setOpen(!open)}><IconPlusOutlineRegular size={20} /></Button>}
    items={choices.map(({ kind, name }) => ({ id: kind, label: name, icon: <ShellIcon kind={kind} /> }))}
    onSelect={kind => { setOpen(false); create(kind) }} />
}

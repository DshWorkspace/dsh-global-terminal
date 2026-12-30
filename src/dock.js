import { useLayoutEffect, useState } from 'react'

/** 排除空白首页、隐藏或惰性区域、嵌入式分栏与全屏编辑器，只匹配主内容区当前可见的底栏。 */
function isEligibleDock(dock, main) {
  if (!dock?.isConnected || !main?.contains(dock)) return false
  if (dock.closest('[hidden], [inert], [data-conversation-variant="embedded"], [data-content-phase="blank"]')) return false
  if (dock.closest('[data-composer-seat]')?.querySelector('[data-slot="conversation.hero.workspace"]')) return false
  if (main.parentElement?.querySelector(':scope > iframe[data-dsh-vscode]:not([hidden])')) return false
  if (dock.closest('[data-conversation-scroll]')?.querySelector('.dsv-seat')) return false
  return dock.getClientRects().length > 0
}

function findMainDock(main) {
  if (!main) return null
  for (const dock of main.querySelectorAll('[data-composer-dock]')) {
    if (isEligibleDock(dock, main)) return dock
  }
  return null
}

/** 跳过聊天正文流式输出与输入编辑器的内部变更，避免生成回复时触发无意义的布局读取。 */
function hasStructuralMutation(records, current) {
  if (current && !current.isConnected) return true
  for (const record of records) {
    const node = record.target
    if (!(node instanceof Element)) continue
    if (node.closest('[data-chat-flow], [data-composer-card], [data-global-screen]')) continue
    return true
  }
  return false
}

/** 仅在桌面收起态追踪主内容区可见的 `[data-composer-dock]`，普通会话与 agy Web UI 共用同一挂载点。 */
export function useComposerDock(container, active) {
  const [dock, setDock] = useState(null)
  useLayoutEffect(() => {
    if (!active || !container) {
      setDock(null)
      return
    }
    const main = container.querySelector(':scope > [data-slot="main"]')
    if (!main) {
      setDock(null)
      return
    }
    let current = null
    let frame = 0
    const sync = () => {
      frame = 0
      const next = findMainDock(main)
      if (next !== current) {
        current = next
        setDock(next)
      }
    }
    const schedule = records => {
      if (!hasStructuralMutation(records, current)) return
      if (!frame) frame = requestAnimationFrame(sync)
    }
    sync()
    const mainObserver = new MutationObserver(schedule)
    mainObserver.observe(main, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'inert', 'data-content-phase'],
    })
    const frameObserver = new MutationObserver(() => {
      watchVscode()
      if (!frame) frame = requestAnimationFrame(sync)
    })
    let vscodeObserver
    let watchedVscode = null
    const watchVscode = () => {
      const node = container.querySelector(':scope > iframe[data-dsh-vscode]')
      if (node === watchedVscode) return
      vscodeObserver?.disconnect()
      watchedVscode = node
      if (node) {
        vscodeObserver = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(sync) })
        vscodeObserver.observe(node, { attributes: true, attributeFilter: ['hidden'] })
      } else {
        vscodeObserver = undefined
      }
    }
    watchVscode()
    frameObserver.observe(container, { childList: true })
    return () => {
      mainObserver.disconnect()
      frameObserver.disconnect()
      vscodeObserver?.disconnect()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [container, active])
  return active ? dock : null
}

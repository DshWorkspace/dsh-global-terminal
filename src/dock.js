import { useLayoutEffect, useState } from 'react'

const GAP = 12
const HYSTERESIS = 16
const DEFAULT_CLEARANCE = 110
const CORNER_INSET = 8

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

/** 仅测量底栏中除终端入口外的其他可见项跨度，用于判断是否会与左下角入口重叠。 */
function otherDockSpan(dock) {
  let min = Infinity
  let max = -Infinity
  for (const child of dock.children) {
    if (child.classList.contains('dgt-dock-slot') || child.querySelector?.('[data-dgt-trigger]')) continue
    const rect = child.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    if (rect.left < min) min = rect.left
    if (rect.right > max) max = rect.right
  }
  return min < max ? { min, max, width: max - min } : null
}

/**
 * 桌面收起态定位：
 * - 无可见主对话底栏时，左下角极简悬浮胶囊 (`float`)；
 * - 有底栏且左侧留白充足时，固定在主栏左下角与底栏同高齐平 (`corner`)，零侵入底栏 DOM/CSS；
 * - 窄屏或统计项过长导致将要碰撞时，自动作为普通项退入底栏 (`dock`)，加滞回防抖动。
 */
export function useCollapsedPlacement(container, triggerRef, active, tabCount) {
  const [placement, setPlacement] = useState({ mode: 'float', dock: null })
  useLayoutEffect(() => {
    if (!active || !container) {
      setPlacement(previous => previous.mode === 'float' && previous.dock === null ? previous : { mode: 'float', dock: null })
      return
    }
    const main = container.querySelector(':scope > [data-slot="main"]')
    if (!main) {
      setPlacement(previous => previous.mode === 'float' && previous.dock === null ? previous : { mode: 'float', dock: null })
      return
    }
    let state = { mode: 'float', dock: null }
    let clearance = DEFAULT_CLEARANCE
    let frame = 0
    let observedDock = null

    const resizeObserver = new ResizeObserver(() => {
      if (!frame) frame = requestAnimationFrame(sync)
    })
    resizeObserver.observe(container)

    const watchDock = nextDock => {
      if (nextDock === observedDock) return
      if (observedDock) resizeObserver.unobserve(observedDock)
      observedDock = nextDock
      if (observedDock) resizeObserver.observe(observedDock)
    }

    const sync = () => {
      frame = 0
      const dock = findMainDock(main)
      watchDock(dock)
      let next
      if (!dock) {
        next = { mode: 'float', dock: null }
      } else {
        const containerRect = container.getBoundingClientRect()
        const trigger = triggerRef.current
        if (trigger?.isConnected) {
          const triggerRect = trigger.getBoundingClientRect()
          if (triggerRect.width > 0) {
            clearance = (trigger.dataset.dgtTrigger === 'corner'
              ? triggerRect.right - containerRect.left
              : CORNER_INSET + triggerRect.width) + GAP
          }
        }
        const span = otherDockSpan(dock)
        if (!span) {
          next = { mode: 'corner', dock }
        } else if (state.mode === 'dock' && state.dock === dock) {
          const parent = dock.parentElement ?? container
          const parentRect = parent.getBoundingClientRect()
          const style = getComputedStyle(parent)
          const padLeft = parseFloat(style.paddingLeft) || 0
          const padRight = parseFloat(style.paddingRight) || 0
          const innerWidth = Math.max(0, parentRect.width - padLeft - padRight)
          const predictedLeft = (parentRect.left + padLeft - containerRect.left) + Math.max(0, (innerWidth - span.width) / 2)
          next = { mode: predictedLeft >= clearance + HYSTERESIS ? 'corner' : 'dock', dock }
        } else {
          const statsLeft = span.min - containerRect.left
          next = { mode: statsLeft < clearance ? 'dock' : 'corner', dock }
        }
      }
      if (next.mode !== state.mode || next.dock !== state.dock) {
        state = next
        setPlacement(next)
      }
    }

    const schedule = records => {
      if (!hasStructuralMutation(records, state.dock)) return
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
    const frameObserver = new MutationObserver(() => {
      watchVscode()
      if (!frame) frame = requestAnimationFrame(sync)
    })
    frameObserver.observe(container, { childList: true })
    return () => {
      mainObserver.disconnect()
      frameObserver.disconnect()
      vscodeObserver?.disconnect()
      resizeObserver.disconnect()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [container, triggerRef, active, tabCount])
  return active ? placement : { mode: 'float', dock: null }
}

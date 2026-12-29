import { useLayoutEffect, useRef, useState } from 'react'
import { Button, IconCloseOutlineRegular, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import './mobile-tabs.css'

const activityLabels = { idle: '空闲', busy: '忙碌', unknown: '状态未知' }

/** 竖栏的新建按钮沿用原有的两种终端图标。 */
export function ShellIcon({ kind }) {
  return <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true" data-kind={kind}>
    {kind === 'pwsh' ? <>
      <path fill="#2374ce" d="M4 2h14q2 0 1.5 2L16 16q-.4 1.5-2 1.5H1.8q-1.7 0-1.3-1.6L3 3.2Q3.2 2 4 2Z" />
      <path fill="none" stroke="white" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" d="m8 5.7 3.2 3.7-5.4 3.8m4.5.2h3.4" />
    </> : <>
      <path fill="#242932" stroke="#a1a6af" strokeWidth=".7" d="M10 1c-4 0-4.3 3.6-4.4 6.1C5.4 10.3 1.7 12 2 16c1.5 3 14.5 3 16 0 .3-4-3.4-5.7-3.6-8.9C14.3 4.6 14 1 10 1Z" />
      <g fill="white">
        <ellipse cx="10" cy="12.5" rx="4.8" ry="5.2" />
        <ellipse cx="8.4" cy="5.9" rx="1.1" ry="1.5" /><ellipse cx="11.6" cy="5.9" rx="1.1" ry="1.5" />
      </g>
      <path fill="#efa619" d="M6.9 7.7 10 6.3l3.1 1.4L10 9.5ZM1 18l3-4 5.4 4.4Zm18 0-3-4-5.4 4.4Z" />
    </>}
  </svg>
}

function TitleEditor({ title, finish }) {
  const cancelled = useRef(false)
  return <input className="dgt-title" aria-label="重命名终端" autoFocus defaultValue={title} maxLength={120}
    autoComplete="off" enterKeyHint="done"
    placeholder="清空恢复自动标题" onFocus={event => event.target.select()}
    onBlur={event => {
      const next = event.target.value.trim()
      finish(cancelled.current || next === title ? undefined : next)
    }}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.nativeEvent.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') cancelled.current = true
      if (cancelled.current || event.key === 'Enter') {
        event.preventDefault()
        event.currentTarget.blur()
      }
    }} />
}

/** 横滑时浏览器会取消指针。长按松手后再打开菜单，避免 Android 对刚弹出的文字启动选词。 */
function MobileTab({ tab, number, selected, select, rename, close, hint }) {
  const hold = useRef()
  const [open, setOpen] = useState(false)
  function cancel() {
    hold.current = undefined
  }
  function start(event) {
    cancel()
    if (!event.isPrimary || event.button !== 0) return
    const { clientX, clientY, timeStamp } = event
    event.currentTarget.setPointerCapture(event.pointerId)
    hold.current = { clientX, clientY, timeStamp }
  }
  function move(event) {
    const origin = hold.current
    if (origin && Math.hypot(event.clientX - origin.clientX, event.clientY - origin.clientY) > 8) cancel()
  }
  return <>
    <button role="tab" aria-selected={selected} aria-haspopup="dialog" aria-description={hint}
      onPointerDown={start} onPointerMove={move} onPointerCancel={cancel}
      onPointerUp={event => {
        if (hold.current && event.timeStamp - hold.current.timeStamp >= 500) setOpen(true)
        cancel()
      }}
      onContextMenu={event => {
        event.preventDefault()
        if (event.nativeEvent.pointerType === 'mouse' || event.button === 0 && !hold.current) setOpen(true)
      }}
      onClick={() => { if (!open) select(tab.id) }}>
      <span>{tab.title}{tab.state !== 'running' && ' (已退出)'}</span>
      <span className="dgt-badge" data-kind={tab.kind} aria-hidden="true">{number}</span>
    </button>
    {open && <Modal open title="终端操作" closeLabel="取消" onClose={() => setOpen(false)}>
      <div className="dgt-tab-actions">
        <span>{number} · {tab.title}</span>
        <Button variant="outline" onClick={rename}>重命名</Button>
        <Button onClick={() => { setOpen(false); close() }}>关闭终端</Button>
      </div>
    </Modal>}
  </>
}

/** 手机横滑标签，桌面横排换行，竖排在独立列表中按宿主顺序拖放。 */
export function Tabs({ tabs, selected, vertical, mobile, select, send }) {
  const list = useRef()
  const dragging = useRef()
  const [drop, setDrop] = useState()
  const [editing, setEditing] = useState()
  useLayoutEffect(() => {
    const tabs = list.current
    const reveal = () => tabs.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    if (!mobile) {
      // 部分浏览器的 scrollIntoView 返回 Promise，不能把它交给 React 作为清理函数。
      reveal()
      return
    }
    // 横滑标签栏变窄或标题变长时，选中的 ID 没变，但编号可能已被挤到可视范围外。
    const observer = new ResizeObserver(reveal)
    observer.observe(tabs)
    observer.observe(tabs.querySelector('[data-current=true]'))
    return () => observer.disconnect()
  }, [selected.id, vertical, mobile])

  function endDrag() {
    dragging.current = undefined
    setDrop(undefined)
  }
  return <div ref={list} className={mobile ? 'dgt-tabs dgt-mobile-tabs' : 'dgt-tabs'} role="tablist" aria-label="终端标签"
    aria-orientation={vertical ? 'vertical' : 'horizontal'}>
    {tabs.map((tab, index) => {
      const { id, title, kind } = tab
      const shell = kind === 'pwsh' ? 'PowerShell 7' : 'WSL'
      const activity = tab.state === 'running' && activityLabels[tab.activity]
      const hint = [title, shell !== title && shell, tab.cwd, activity, mobile ? '长按管理终端' : '双击重命名 · 中键关闭'].filter(Boolean).join('\n')
      const close = () => send({ type: 'close', id })
      const rename = () => setEditing({ id, title: tab.renameTitle })
      return <div key={id} className="dgt-item" data-current={tab === selected} data-drop={drop === id || undefined}
        onMouseDown={event => { if (event.button === 1) event.preventDefault() }}
        onAuxClick={event => {
          if (mobile || event.button !== 1) return
          event.preventDefault()
          event.stopPropagation()
          close()
        }}
        draggable={vertical && editing?.id !== id}
        onDragStart={event => {
          dragging.current = id
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData('application/x-dsh-terminal', id)
        }}
        onDragOver={event => {
          if (!dragging.current) return
          event.preventDefault()
          setDrop(id !== dragging.current ? id : undefined)
        }}
        onDrop={event => {
          if (!dragging.current) return
          event.preventDefault()
          if (id !== dragging.current) send({ type: 'move', id: dragging.current, target: id })
          endDrag()
        }}
        onDragEnd={endDrag}>
        {editing?.id === id ? <TitleEditor title={editing.title} finish={next => {
          if (next !== undefined) send({ type: 'rename', id, title: next })
          setEditing(undefined)
        }} /> : mobile ? <MobileTab tab={tab} number={index + 1} selected={tab === selected}
          select={select} rename={rename} close={close} hint={hint} />
        : <button role="tab" aria-selected={tab === selected} title={hint} aria-description={shell}
          onClick={() => select(id)} onDoubleClick={rename}>
          <span>{title}</span>{tab.state !== 'running' && ' (已退出)'}
        </button>}
        {!mobile && <button className="dgt-close dgt-badge" data-kind={kind} aria-label={'关闭终端 ' + (index + 1)} onClick={close}>
          <span>{index + 1}</span>
          <IconCloseOutlineRegular size={13} />
        </button>}
      </div>
    })}
  </div>
}

import { useLayoutEffect, useRef } from 'react'
import {
  Button, IconChevronLeftOutlineMedium, IconChevronRightOutlineMedium,
  IconChevronUpOutlineMedium, IconChevronDownOutlineMedium,
} from '@deepseek-ai/dsh-client-ui-primitives'
import './mobile-keys.css'

// 与 xterm 实体方向键一致，前台程序可以随时切换应用光标模式。
const arrow = code => modes => (modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[') + code
const keys = [
  ['Tab', () => '\t'],
  ['向左', arrow('D'), IconChevronLeftOutlineMedium, true],
  ['向右', arrow('C'), IconChevronRightOutlineMedium, true],
  ['向上', arrow('A'), IconChevronUpOutlineMedium],
  ['向下', arrow('B'), IconChevronDownOutlineMedium],
  ['Esc', () => '\x1b'],
  ['Ctrl+C', () => '\x03'],
]

/** 按下时保留终端焦点。左右键按住连发，其他键在原按钮内松开才生效，避免滑过时误中断。 */
export function MobileKeys({ send }) {
  const held = useRef()
  function stop() {
    clearTimeout(held.current?.timer)
    held.current = undefined
  }
  useLayoutEffect(() => {
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('blur', stop)
      stop()
    }
  }, [])

  function press(event, key, repeatable) {
    event.preventDefault()
    if (event.button !== 0 || !event.isPrimary) return
    stop()
    event.currentTarget.setPointerCapture(event.pointerId)
    const active = held.current = { id: event.pointerId }
    if (!repeatable) return
    function repeat() {
      if (send(key, true)) active.timer = setTimeout(repeat, 75)
    }
    if (send(key)) active.timer = setTimeout(repeat, 400)
  }

  function checkBounds(event) {
    if (event.pointerId !== held.current?.id) return false
    const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect()
    if (event.clientX >= left && event.clientX < right && event.clientY >= top && event.clientY < bottom) return true
    stop()
    return false
  }

  return <div className="dgt-keys" role="group" aria-label="终端辅助键" onContextMenu={event => event.preventDefault()}>
    {keys.map(([label, key, Icon, repeatable]) => <Button key={label} aria-label={Icon ? label : undefined}
      onPointerDown={event => press(event, key, repeatable)}
      onPointerMove={checkBounds} onPointerCancel={stop} onLostPointerCapture={stop}
      onPointerUp={event => {
        if (!checkBounds(event)) return
        stop()
        if (!repeatable) send(key)
      }}
      onClick={event => {
        // 键盘和辅助功能激活不产生指针事件。
        if (event.detail === 0) send(key)
      }}>{Icon ? <Icon size={22} /> : label}</Button>)}
  </div>
}

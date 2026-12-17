import { useLayoutEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { observeImeCommits } from '@deepseek-ai/dsh-client-ui-sidebar-terminal/src/client/terminal-ime.ts'
import { observeTerminalCursor } from '@deepseek-ai/dsh-client-ui-sidebar-terminal/src/client/terminal-cursor.ts'
import css from '@deepseek-ai/dsh-client-ui-sidebar-terminal/src/client/terminal.module.css'
import { TerminalTheme } from 'terminal-theme'
import '@xterm/xterm/css/xterm.css'
import { limits } from './protocol.js'

/** 屏幕挂载只请求当前进程的快照，标签切换不创建 shell。 */
export function Screen({ connection, tab, appearance, theme }) {
  const host = useRef(null)
  const live = useRef()
  const [readOnly, setReadOnly] = useState(false)
  useLayoutEffect(() => {
    const node = host.current
    const term = new Terminal({ scrollback: limits.scrollback, cursorBlink: true, disableStdin: true, minimumContrastRatio: 4.5 })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(node)
    // 让浏览器触发 xterm 原生的 copy/paste，避免先把 ^V 或 ^C 发给 shell。
    // shell 对粘贴内容的高亮不属于终端选区，此时 Ctrl+C 仍用于中断。
    term.attachCustomKeyEventHandler(event => {
      if (event.type !== 'keydown' || !event.ctrlKey || event.altKey || event.shiftKey || event.metaKey || event.isComposing) return true
      const key = event.key.toLowerCase()
      return key !== 'v' && !(key === 'c' && term.hasSelection())
    })
    const palette = new TerminalTheme(term)
    const ime = observeImeCommits(term, node)
    const cursor = observeTerminalCursor(term, node, () => palette.cursor)
    const input = term.onData(data => {
      if (term.options.disableStdin) return
      // 大段粘贴按字符边界拆分，避免超过单帧字节上限。
      const chunk = Math.floor(limits.maxInputBytes / 4)
      for (let begin = 0; begin < data.length;) {
        let end = Math.min(begin + chunk, data.length)
        if (end < data.length && /[\uD800-\uDBFF]/u.test(data[end - 1])) end--
        connection.input({ type: 'write', data: data.slice(begin, end), typed: true })
        begin = end
      }
    })
    function measure() {
      if (term.options.disableStdin || !node.clientWidth || !node.clientHeight) return
      const size = fit.proposeDimensions()
      if (!size) return
      const cols = Math.min(limits.maxCols, size.cols)
      const rows = Math.min(limits.maxRows, size.rows)
      if (cols === term.cols && rows === term.rows) return
      term.resize(cols, rows)
      connection.input({ type: 'resize', cols, rows })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    live.current = { term, palette, measure }
    const detach = connection.follow(tab.id, frame => {
      if (frame.type === 'output') return term.write(frame.data)
      if (frame.type === 'ack') return
      if (frame.type === 'snapshot') {
        term.reset()
        term.resize(frame.info.cols, frame.info.rows)
        term.write(frame.screen)
      }
      term.options.disableStdin = !frame.writable
      setReadOnly(!frame.writable && frame.info.state === 'running')
      if (!frame.writable) term.resize(frame.info.cols, frame.info.rows)
      else {
        measure()
        if (frame.type === 'snapshot' && !document.activeElement?.matches('.dgt-title')) term.focus()
      }
    })
    return () => {
      detach()
      observer.disconnect()
      for (const item of [input, cursor, ime, palette, term]) item.dispose()
    }
  }, [connection, tab.id])

  useLayoutEffect(() => {
    live.current.term.textarea.setAttribute('aria-label', tab.title)
  }, [tab.title, tab.id])

  useLayoutEffect(() => {
    const { term, palette, measure } = live.current
    const family = appearance?.fontFamily
    term.options.fontFamily = [family && JSON.stringify(family), theme.fontFamilies.terminal, 'ui-monospace, Consolas, monospace'].filter(Boolean).join(', ')
    term.options.fontSize = theme.fontSizes.terminal
    const style = getComputedStyle(host.current)
    palette.update(style.backgroundColor, style.color, appearance?.ansi)
    measure()
  }, [appearance, theme, connection, tab.id])
  return <>
    {readOnly && <div className={css.status}>此终端正在其他窗口中使用 <button onClick={connection.attach}>接管输入</button></div>}
    <div ref={host} className={css.screen} data-global-screen="" style={{ backgroundColor: appearance?.background, color: appearance?.foreground }} />
  </>
}

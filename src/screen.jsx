import { useLayoutEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { observeImeCommits } from '@deepseek-ai/dsh-client-ui-sidebar-terminal/src/client/terminal-ime.ts'
import { observeTerminalCursor } from '@deepseek-ai/dsh-client-ui-sidebar-terminal/src/client/terminal-cursor.ts'
import screenStyles from 'screen-styles'
import { TerminalTheme } from 'terminal-theme'
import { limits } from './protocol.js'
import { profileFonts } from './profiles.js'
import { MobileKeys } from './mobile-keys.jsx'

// 只解析一次静态样式。xterm 会把与实例绑定的尺寸、主题和动画写入自己的屏幕。
const styles = new CSSStyleSheet()
styles.replaceSync(screenStyles)

/** xterm 6 的滚动区接收滚轮，不会把触摸位移转成回滚行数。横滑和多指留给外层手势。 */
function observeScrollback(term) {
  const grid = term.element.querySelector('.xterm-screen')
  // 手势未满一行时也不要由浏览器接走纵向滚动或触发下拉刷新。
  grid.style.touchAction = 'pan-x pinch-zoom'
  let drag
  grid.addEventListener('touchstart', event => {
    drag = undefined
    if (event.touches.length !== 1 || term.buffer.active.type !== 'normal' || term.modes.mouseTrackingMode !== 'none') return
    const { clientX: x, clientY: y } = event.touches[0]
    drag = { x, y, line: grid.getBoundingClientRect().height / term.rows }
  }, { passive: true })
  grid.addEventListener('touchmove', event => {
    if (!drag || event.touches.length !== 1 || event.defaultPrevented) {
      drag = undefined
      return
    }
    const { clientX, clientY } = event.touches[0]
    const dy = drag.y - clientY
    if (!drag.vertical) {
      const dx = Math.abs(drag.x - clientX)
      if (Math.max(dx, Math.abs(dy)) < drag.line) return
      if (dx > Math.abs(dy)) {
        drag = undefined
        return
      }
      drag.vertical = true
    }
    if (event.cancelable) event.preventDefault()
    // 保留不足一行的余量，逐次微移也能连续滚动。
    const rows = Math.trunc(dy / drag.line)
    if (rows) {
      term.scrollLines(rows)
      drag.y -= rows * drag.line
    }
  }, { passive: false })
}

/** 屏幕挂载只请求当前进程的快照，标签切换不创建 shell。 */
export function Screen({ host, connection, tab, appearance, wordSeparator, theme, mobile, symbols }) {
  const live = useRef()
  useLayoutEffect(() => {
    const container = host.current
    // DSH 关闭弹窗时会把焦点还给之前的 document.activeElement，即这里的宿主元素。
    const shadow = container.shadowRoot ?? container.attachShadow({ mode: 'open', delegatesFocus: true })
    shadow.adoptedStyleSheets = [styles]
    // FitAddon 需要可测量的父元素，IME 和光标观察也只访问这个屏幕。
    const node = document.createElement('div')
    node.className = 'screen'
    shadow.append(node)
    // 后台页可能暂停渲染。直接按已知尺寸创建视口，避免回放时仍用旧行数计算滚动范围
    // 而停在历史开头（xterm.js #6319）。旧宿主省略尺寸，最终都以快照为准。
    const term = new Terminal({
      ...(tab.cols && { cols: tab.cols, rows: tab.rows }),
      scrollback: limits.scrollback, cursorBlink: true, disableStdin: true, minimumContrastRatio: 4.5,
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(node)
    // 桌面端既可能取 document.activeElement，也可能深入开放的 shadow root。
    // 仅在事件的原始目标处理一次全选，保留前台程序的 Ctrl+A。
    const keyboard = term.textarea
    const selectAll = event => {
      if (event.composedPath()[0] === event.currentTarget) term.selectAll()
    }
    keyboard.setAttribute('data-terminal-input', '')
    container.addEventListener('dsh-terminal-select-all', selectAll)
    keyboard.addEventListener('dsh-terminal-select-all', selectAll)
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
    let writable = false
    let pendingFocus
    // 在 xterm 处理按键之前排入聚焦请求。等回执期间允许输入，尺寸仍等宿主确认后再提交。
    // 另一台设备接管后，本地输入框可能仍有焦点，下一次操作不会再触发 focus。
    function focus(event) {
      if (!document.hasFocus() || shadow.activeElement !== keyboard) return
      if (event?.type !== 'focus' && !term.options.disableStdin) return
      pendingFocus = connection.input({ type: 'focus' })
      if (pendingFocus) term.options.disableStdin = false
    }
    // 触屏等到点击才接管，另一设备查看历史输出时不会抢走输入权。
    const focusEvents = ['focus', mobile ? 'click' : 'pointerdown', 'keydown', 'paste', 'beforeinput']
    for (const type of focusEvents) node.addEventListener(type, focus, true)
    let composing = false
    if (mobile) {
      // 仅关闭自动纠错仍会让 Android 把英文路径保留在候选区，点 Tab 时 shell 还没收到文件名。
      keyboard.autocomplete = 'off'
      // 跟随 DSH 触屏输入框的最小字号，避免聚焦时页面放大。屏幕本身仍用终端字号。
      keyboard.style.fontSize = '16px'
      observeScrollback(term)
      keyboard.addEventListener('compositionstart', () => { composing = true })
      keyboard.addEventListener('compositionend', () => { composing = false })
    }
    function inputKey(key, repeat) {
      if (composing || !document.hasFocus()) return false
      // 重新点击可接管，自动连发不能从另一台设备或别的输入框抢回焦点。
      if (!repeat) {
        term.focus()
        focus()
      }
      if (term.options.disableStdin || shadow.activeElement !== keyboard) return false
      term.input(key(term.modes), true)
      return true
    }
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
    // 一次只提交一个尺寸。拖动期间跳过中间值，等上一次重绘后再量当前布局。
    let sizePending = true
    let redrawTimer
    function measure() {
      if (sizePending || !writable || !node.clientWidth || !node.clientHeight) return
      const size = fit.proposeDimensions()
      if (!size) return
      const cols = Math.min(limits.maxCols, size.cols)
      const rows = Math.min(limits.maxRows, size.rows)
      if (cols === term.cols && rows === term.rows) return
      sizePending = true
      connection.input({ type: 'resize', cols, rows })
    }
    // 同一尺寸下的输出仍由 xterm 批量解析。只有切换网格时才等待旧输出解析完毕。
    let gridReady = Promise.resolve()
    function write(data, callback) {
      gridReady.then(() => {
        if (live.current?.term === term) term.write(data, callback)
      })
    }
    function finishResize(data) {
      clearTimeout(redrawTimer)
      redrawTimer = undefined
      const grid = gridReady
      write(data, () => {
        if (live.current?.term !== term || grid !== gridReady) return
        sizePending = false
        measure()
      })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    live.current = { term, palette, measure, inputKey }
    const detach = connection.follow(tab.id, frame => {
      if (frame.type === 'output') {
        if (redrawTimer !== undefined) return finishResize(frame.data)
        return write(frame.data)
      }
      if (frame.type === 'ack') {
        if (frame.sequence === pendingFocus) {
          pendingFocus = undefined
          term.options.disableStdin = !writable
        }
        return
      }
      const gainedControl = frame.writable && !writable
      writable = frame.writable
      term.options.disableStdin = !writable && !pendingFocus
      // xterm 6.1 的 resize 会先解析已入队的写入。切换前排空旧输出，
      // 切换后才提交快照和后续输出，避免用初始 80 列或上一个尺寸解析它们。
      sizePending = true
      clearTimeout(redrawTimer)
      redrawTimer = undefined
      gridReady = gridReady.then(async () => {
        if (live.current?.term !== term) return
        await new Promise(resolve => term.write('', resolve))
        if (live.current?.term !== term) return
        if (frame.type === 'snapshot') term.reset()
        term.resize(frame.info.cols, frame.info.rows)
      })
      // 快照始终只读。等取得控制权的 state 排在快照之后再量尺寸，避免重复提交。
      if (frame.type === 'snapshot') write(frame.screen)
      else if (gainedControl) finishResize('')
      else if (writable) {
        // state 只确认 PTY 尺寸。过早再次缩窄会让宿主把几次重绘按最后的列宽解析。
        // 等首批输出，像 sleep 这样不响应 SIGWINCH 的程序最多等 150 ms。
        redrawTimer = setTimeout(() => finishResize(''), 150)
      }
    })
    return () => {
      live.current = null
      container.removeEventListener('dsh-terminal-select-all', selectAll)
      keyboard.removeEventListener('dsh-terminal-select-all', selectAll)
      for (const type of focusEvents) node.removeEventListener(type, focus, true)
      clearTimeout(redrawTimer)
      detach()
      observer.disconnect()
      for (const item of [input, cursor, ime, palette, term]) item.dispose()
      node.remove()
      shadow.adoptedStyleSheets = []
    }
  }, [host, connection, tab.id, mobile])

  useLayoutEffect(() => {
    live.current.term.textarea.setAttribute('aria-label', tab.title)
  }, [tab.title, tab.id])

  useLayoutEffect(() => {
    const { term, palette, measure } = live.current
    const fonts = profileFonts(appearance?.fontFamily)
    // Windows 的 monospace 可能用新宋体补汉字。WebView2 对它的 Canvas 测宽与 DOM
    // 排版不一致，导致文字逐字偏离终端列。仅在 Windows 等宽字体之后补中文，
    // 避免缺少 Consolas 的其他平台用微软雅黑绘制英文。
    term.options.fontFamily = [...fonts.map(name => JSON.stringify(name)), theme.fontFamilies.terminal, symbols,
      'ui-monospace, Consolas', navigator.platform.startsWith('Win') && '"Microsoft YaHei"', 'monospace'].filter(Boolean).join(', ')
    term.options.fontSize = theme.fontSizes.terminal
    term.options.wordSeparator = wordSeparator
    // Windows Terminal 默认只提亮 SGR 1。保留 xterm 的强调标记，分别控制字重和 ANSI 亮色。
    const intense = appearance?.intenseTextStyle ?? 'bright'
    term.options.fontWeightBold = intense === 'bold' || intense === 'all' ? 'bold' : term.options.fontWeight
    term.options.drawBoldTextInBrightColors = intense === 'bright' || intense === 'all'
    const style = getComputedStyle(host.current)
    palette.update(style.backgroundColor, style.color, appearance?.ansi)
    measure()
  }, [appearance, wordSeparator, theme, symbols, connection, tab.id])
  return <>
    <div ref={host} data-global-screen="" data-terminal-input="" style={{ backgroundColor: appearance?.background, color: appearance?.foreground }} />
    {mobile && tab.state === 'running' && <MobileKeys send={(key, repeat) => live.current?.inputKey(key, repeat)} />}
  </>
}

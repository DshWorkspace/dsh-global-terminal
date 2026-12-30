import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import {
  Button, Menu, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconPlusOutlineRegular,
  IconSettingsOutlineRegular, IconFullscreenOutlineRegular, IconWindowOutlineRegular,
  IconTerminalOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { connect } from './connection.js'
import { useCollapsedPlacement } from './dock.js'
import { defaultKeys, matchKey, resolveKeys } from './keys.js'
import { currentProject, mainSession, sessionCwd, watchSession } from './project.js'
import { sessionTabs } from './follow.js'
import { Screen } from './screen.jsx'
import { createLayoutStore, PositionSelect, registerPluginSettings, TerminalSettings } from './settings.jsx'
import { ShellIcon, Tabs } from './tabs.jsx'
import { NewTerminalMenu, useMobileViewport, usePowerline } from './mobile.jsx'
import './panel.css'

export const inject = ['slots', 'shortcuts', 'sessions', 'workspaces', 'uiResponsive', 'configForms']

/** DSH 0.4 使用原生终端图标；0.3 未导出时回退到同尺寸线框符号。 */
function TerminalIcon({ size = 14 }) {
  if (IconTerminalOutlineRegular) return <IconTerminalOutlineRegular size={size} />
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor"
    strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2" y="2.5" width="12" height="11" rx="2" />
    <path d="m5 6.5 2.2 2-2.2 2M8.5 10.5H11" />
  </svg>
}

/** 桌面收起态单颗触发器：有底栏且空间足够时固定左下角齐平，窄屏自动退入底栏，无底栏时为左下角胶囊。 */
function CollapsedTrigger({ mode, dock, triggerRef, tabs, choices, online, settings, toggleLabel, toggleHint, onToggle, onCreate, onSettings }) {
  const [menuOpen, setMenuOpen] = useState(false)
  useEffect(() => { setMenuOpen(false) }, [mode, dock])

  const items = [
    ...choices.map(({ kind, name }) => ({
      id: 'new:' + kind,
      label: '新建 ' + name,
      icon: <ShellIcon kind={kind} />,
      disabled: !online,
    })),
    ...(choices.length ? [{ type: 'separator', id: 'settings-sep' }] : []),
    { id: 'settings', label: '终端设置', icon: <IconSettingsOutlineRegular size={14} />, disabled: !settings },
  ]

  function handleSelect(id) {
    setMenuOpen(false)
    if (id === 'settings') onSettings()
    else if (id.startsWith('new:')) onCreate(id.slice(4))
  }

  const slotClass = mode === 'dock' ? 'dgt-dock-slot' : mode === 'corner' ? 'dgt-corner-slot' : 'dgt-float-slot'
  const buttonClass = mode === 'float' ? 'dgt-float' : 'dgt-dock-trigger'
  const trigger = <Menu open={menuOpen} onClose={() => setMenuOpen(false)} portal side="top" align="start"
    className={slotClass} anchorRef={triggerRef} items={items} onSelect={handleSelect}
    anchor={<button ref={triggerRef} type="button" className={buttonClass}
      data-dgt-trigger={mode} data-menu-open={menuOpen || undefined}
      aria-expanded={false} aria-label={toggleLabel} title={toggleHint} disabled={!online || !settings}
      onClick={() => { setMenuOpen(false); onToggle() }}
      onContextMenu={event => {
        event.preventDefault()
        if (settings) setMenuOpen(value => !value)
      }}>
      <TerminalIcon size={14} />
      {mode === 'float' ? (tabs.length > 0 && <span>{tabs.length}</span>)
        : <span>终端{tabs.length > 0 && ' (' + tabs.length + ')'}</span>}
    </button>} />

  return mode === 'dock' && dock ? createPortal(trigger, dock) : trigger
}

function Panel({ container, store, form, useTheme, useCommands, useFixedCommands, useMobile, describe, session, sessionCwd, watch, project, provideDirectory }) {
  const root = useRef()
  const triggerRef = useRef(null)
  const screen = useRef()
  const connection = useRef()
  const focusTarget = useRef()
  const [follow] = useState(() => sessionTabs(sessionCwd))
  const { layout, settings } = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [online, setOnline] = useState(false)
  const [creating, setCreating] = useState(false)
  const [tabs, setTabs] = useState([])
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const [maximized, setMaximized] = useState(false)
  const mobile = useMobile()
  const symbols = usePowerline(mobile)
  const theme = useTheme(value => value)
  const commands = useCommands(value => value)
  const fixed = useFixedCommands(value => value)
  const choices = settings?.choices ?? []
  const { open, height, width } = layout
  const profile = useSyncExternalStore(fn => form.subscribe(fn), () => form.getSnapshot())
  const position = mobile ? 'top' : profile.value?.position ?? 'top'
  const shortcuts = useMemo(() => Object.fromEntries(Object.entries(defaultKeys).map(([key, initial]) =>
    [key, profile.value?.[key] ?? initial])), [profile.value])
  async function moveTabs(value) {
    try {
      if (await form.set('position', value)) return
    } catch {}
    setError('标签栏位置保存失败')
  }
  const desktopCollapsed = !open && !mobile
  const { mode, dock } = useCollapsedPlacement(container, triggerRef, desktopCollapsed, tabs.length)
  useMobileViewport(root, mobile && open)
  const selected = tabs.find(tab => tab.id === layout.id) ?? tabs[0]
  const vertical = open && (position === 'left' || position === 'right')
  const compact = vertical || mobile
  const keys = useMemo(() => resolveKeys(settings, shortcuts, describe), [settings, shortcuts, describe, commands, fixed])
  const change = patch => store.changeLayout(patch)

  function focusTerminal() {
    if (document.hasFocus() && !document.activeElement?.matches('.dgt-title')) {
      screen.current?.focus({ preventScroll: true })
    }
  }
  // 换边时原先的下拉框或设置按钮可能已卸载，把输入焦点交还当前终端。
  useLayoutEffect(focusTerminal, [position])
  // 只兑现当前窗口的展开、新建和选中操作。刷新、重连或其他窗口关闭标签也会挂载屏幕。
  useLayoutEffect(() => {
    if (creating || !focusTarget.current) return
    if (focusTarget.current === selected?.id) focusTerminal()
    focusTarget.current = undefined
  }, [open, creating, selected?.id])
  useEffect(() => {
    let firstRoster = true
    const socket = connect(message => {
      switch (message.type) {
        case 'connected': setOnline(true); setError(''); break
        case 'offline': follow.disconnect(); setOnline(false); setCreating(false); break
        case 'roster': {
          follow.reconcile(message.tabs)
          // 会话与终端列表到达顺序不固定。首次恢复优先使用本页记录，重连保留原选择。
          const saved = firstRoster && store.getSnapshot().layout.open && follow.restore(session())
          firstRoster = false
          setTabs(message.tabs)
          if (!message.tabs.length) setMaximized(false)
          // 关闭选中项后固定回退标签的 ID，后续拖动排序不会改变当前终端。
          store.changeLayout(previous => {
            if (!message.tabs.length) return { ...previous, id: undefined, open: false }
            if (saved) return { ...previous, id: saved }
            if (message.tabs.some(tab => tab.id === previous.id)) return previous
            return { ...previous, id: message.tabs[0].id }
          })
          break
        }
        case 'matched':
          if (follow.finish(message) && message.id) store.changeLayout({ id: message.id })
          break
        case 'created':
          if (message.request !== undefined && !follow.finish(message)) break
          focusTarget.current = message.id
          setCreating(false)
          store.changeLayout({ id: message.id })
          break
        case 'preferences': store.setSettings(message); break
        case 'error':
          if (message.request !== undefined && !follow.finish(message)) break
          setCreating(false)
          setError(message.message)
          break
      }
    })
    connection.current = socket
    return () => socket.dispose()
  }, [follow, store])

  // 跟随只更换只读屏幕，不走主动选择时的聚焦、新建路径。
  const onSession = useEffectEvent((id, initial, movedTo) => {
    if (!initial) leave()
    if (!open || !online || id === undefined) return
    const saved = follow.restore(id)
    if (saved) return change({ id: saved })
    if (initial || !settings?.followSession) return
    // 移动时会话目录可能先于工作区列表更新，此时按新目录匹配。
    const directory = movedTo ?? project(id)
    if (directory) {
      follow.request(id, connection.current.send, { type: 'match', project: directory, id: selected?.id })
    }
  })
  useLayoutEffect(() => watch(onSession), [watch])

  // 新旧插件热更新可能不同步，只有宿主明确支持且本窗口在线时才提供目录入口。
  useLayoutEffect(() => {
    if (online && settings?.openDirectory) {
      return provideDirectory(path => openTerminal('directory', path))
    }
  }, [online, settings?.openDirectory, settings?.followSession, provideDirectory])

  function openTerminal(kind, directory) {
    const current = session()
    const request = { type: 'new', kind, project: kind === 'directory' ? directory : project(current) }
    if (kind !== 'directory') request.id = selected?.id
    const { send } = connection.current
    if (settings?.followSession ? !follow.request(current, send, request) : !send(request)) return false
    setEditing(false)
    setError('')
    // 宿主选定标签前先解除旧屏幕的输入权，避免按键落入上一个进程。
    setCreating(true)
    change({ open: true })
    return true
  }
  function leave() {
    follow.leave()
    focusTarget.current = undefined
    setCreating(false)
  }
  function toggle() {
    if (!open) {
      const saved = follow.restore(session())
      if (saved) return show(saved)
      return openTerminal('auto')
    }
    leave()
    change({ open: false })
    setMaximized(false)
    setEditing(false)
  }
  function select(id) {
    follow.select(session(), id)
    show(id)
  }
  function show(id) {
    setCreating(false)
    setEditing(false)
    setError('')
    change({ id, open: true })
    if (id === selected?.id && screen.current) focusTerminal()
    else focusTarget.current = id
  }
  // 切换屏幕和热更新设置时，首键必须与界面显示的绑定一致。
  useLayoutEffect(() => {
    function handle(event) {
      if (editing || !online || !settings) return
      // 捕获阶段也会收到正文输入。先匹配快捷键，避免每次打字都在整页查找弹窗。
      const action = matchKey(event, keys, open, event.composedPath().includes(root.current))
      if (!action || event.target.closest?.('.dgt-title')
        || document.querySelector('[aria-modal="true"]:not([hidden]),dialog[open]')) return
      const switching = action === 'prevTab' || action === 'nextTab'
      if (switching && tabs.length < 2) return
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      if (action === 'toggle') {
        // xterm 输入框聚焦时，文档的焦点元素是屏幕宿主。工具栏也在面板内，但不接收终端输入。
        if (screen.current && document.activeElement !== screen.current) focusTerminal()
        else toggle()
      } else if (switching) {
        const index = tabs.indexOf(selected) + (action === 'prevTab' ? -1 : 1)
        select(tabs[(index + tabs.length) % tabs.length].id)
      } else openTerminal(action)
    }
    // xterm 在目标元素内处理按键，必须先在捕获阶段排除已绑定的组合。
    window.addEventListener('keydown', handle, true)
    return () => window.removeEventListener('keydown', handle, true)
  }, [keys, online, settings, tabs, selected, open, editing, project, session])

  function resize(event) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    const bounds = root.current.getBoundingClientRect()
    if (event.currentTarget.getAttribute('aria-orientation') === 'horizontal') {
      const limit = mobile ? window.visualViewport?.height ?? window.innerHeight : window.innerHeight * 0.8
      change({ height: Math.min(limit, Math.max(mobile ? 200 : 132, bounds.bottom - event.clientY)) })
    } else {
      const size = position === 'left' ? event.clientX - bounds.left : bounds.right - event.clientX
      change({ width: Math.min(bounds.width * 0.5, Math.max(110, size)) })
    }
  }

  function separator(orientation, label) {
    return <div className="dgt-resize" role="separator" aria-label={label} aria-orientation={orientation}
      onPointerDown={event => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
      }} onPointerMove={resize} />
  }
  const tabList = open && selected && <Tabs tabs={tabs} selected={selected} vertical={vertical} mobile={mobile} select={select}
    send={connection.current.send} />
  const keyLabels = action => [...keys.active.values()].filter(binding => binding.action === action).map(binding => binding.label)
  const appearance = choices.find(choice => choice.kind === selected?.kind)?.appearance
  const displayError = error || (!online && open ? '正在连接终端…' : '')
  const toggleLabel = (open ? '收起终端' : '展开终端') + (tabs.length ? ' (' + tabs.length + ')' : '')
  const collapsedHint = [toggleLabel, ...keyLabels('toggle'), '右键新建或设置'].join(' · ')
  const settingsHint = ['终端设置与快捷键', ...keys.notes].filter(Boolean).join('\n')
  const bar = <div className="dgt-bar">
    <Button size="sm" aria-expanded={open} onClick={toggle} disabled={!open && (!online || !settings)}
      aria-label={toggleLabel} title={[toggleLabel, ...keyLabels('toggle')].join(' · ')}
      icon={open ? <IconChevronDownOutlineRegular size={compact ? 16 : 14} /> : <IconChevronUpOutlineRegular size={14} />}>
      {!(open && compact) && <>终端{tabs.length > 0 && ' (' + tabs.length + ')'}</>}
    </Button>
    {!vertical && tabList}
    {mobile ? <NewTerminalMenu choices={choices} disabled={!online || !settings} create={openTerminal} /> :
      choices.map(({ kind, name }) => <Button key={kind} size="sm" disabled={!online}
        aria-label={'新建 ' + name} title={['新建 ' + name, ...keyLabels(kind)].join(' · ')}
        icon={vertical ? <ShellIcon kind={kind} /> : <IconPlusOutlineRegular size={14} />}
        onClick={() => openTerminal(kind)}>{!vertical && name}</Button>)}
    <div className="dgt-tools">
      {open && !compact && <PositionSelect value={position} disabled={!profile.writable} change={moveTabs} />}
      {mobile && open && <Button aria-label={maximized ? '还原终端' : '最大化终端'}
        onPointerDown={event => event.preventDefault()} onClick={() => setMaximized(value => !value)}>
        {maximized ? <IconWindowOutlineRegular size={18} /> : <IconFullscreenOutlineRegular size={18} />}
      </Button>}
      <Button size="sm" disabled={!settings} onClick={() => setEditing(true)}
        aria-label="终端设置" title={settingsHint}>
        <IconSettingsOutlineRegular size={mobile ? 18 : 16} />
      </Button>
    </div>
  </div>
  return <section ref={root} className="dgt" data-position={position} data-open={open}
    data-mobile={mobile || undefined} data-floating={desktopCollapsed && mode !== 'dock' ? 'true' : undefined}
    aria-label="全局终端" style={open ? { height: maximized ? 'var(--dgt-visible)' : height } : undefined}>
    {open && !maximized && separator('horizontal', '调整终端高度')}
    {desktopCollapsed ? <CollapsedTrigger mode={mode} dock={dock} triggerRef={triggerRef} tabs={tabs} choices={choices}
      online={online} settings={settings} toggleLabel={toggleLabel} toggleHint={collapsedHint}
      onToggle={toggle} onCreate={openTerminal} onSettings={() => setEditing(true)} /> : !vertical && bar}
    {editing && <TerminalSettings form={form} settings={settings} describe={describe}
      close={() => setEditing(false)} />}
    {open && <>
      {displayError && <div className="dgt-message" role="status">{displayError}
        {error && <button onClick={() => { connection.current.attach(); setError('') }}>重新连接</button>}</div>}
      <div className="dgt-body" style={{ '--dgt-tab-width': width + 'px' }}>
        {vertical && <div className="dgt-side">{bar}{tabList}</div>}
        {vertical && separator('vertical', '调整标签栏宽度')}
        <div className="dgt-pane">
          {creating && <div className="dgt-empty">正在启动终端…</div>}
          {!selected && online && !creating && <div className="dgt-empty">选择终端类型新建标签</div>}
          {selected && online && !creating && <Screen key={selected.id} host={screen} connection={connection.current}
            tab={selected} appearance={appearance} wordSeparator={settings?.wordSeparator}
            theme={theme} mobile={mobile} symbols={symbols} />}
          {selected && selected.state !== 'running' && <div className="dgt-message">终端已退出 · {selected.exitCode ?? '启动失败'}</div>}
        </div>
      </div>
    </>}
  </section>
}

/** 从常驻插槽挂到 main 的 flex 容器，切换会话时保留面板，不占用横跨侧栏的 shell.bottom。 */
function MainTerminal(props) {
  const [target, setTarget] = useState()
  useLayoutEffect(() => {
    setTarget(document.querySelector('[data-slot="main"]')?.parentElement)
  }, [])
  return target && createPortal(<Panel {...props} container={target} />, target)
}

export function apply(ctx) {
  const store = createLayoutStore()
  const form = ctx.configForms.get('dsh-global-terminal')
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'global-terminal',
    inject: () => ({
      store, form,
      hooks: { commands: ctx.shortcuts.catalog, fixedCommands: ctx.shortcuts.fixedCatalog },
      describe: binding => ctx.shortcuts.describeBinding(binding),
      session: () => mainSession(ctx),
      sessionCwd: id => sessionCwd(ctx, id),
      watch: changed => watchSession(ctx, changed),
      project: id => currentProject(ctx, id),
      provideDirectory: openDirectory => ctx.reflect.provide('globalTerminal', { openDirectory }),
    }),
  }, MainTerminal))
  registerPluginSettings(ctx, store, form)
}

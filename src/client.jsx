import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Modal, IconPlusOutlineRegular, IconCloseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { connect } from './connection.js'
import { defaultKeys, matchKey, resolveKeys } from './keys.js'
import { Screen } from './screen.jsx'
import './panel.css'

export const inject = ['slots', 'shortcuts', 'sessions', 'workspaces']
const positions = { top: '上', bottom: '下', left: '左', right: '右' }
const storeKey = 'dsh-global-terminal.layout'
const initial = { open: false, position: 'top', height: 300, keys: defaultKeys }
function loadLayout() {
  try { return { ...initial, ...JSON.parse(localStorage.getItem(storeKey)) } } catch { return initial }
}

function KeySettings({ local, settings, describe, save, close }) {
  const [draft, setDraft] = useState(local)
  const { active, notes } = resolveKeys(settings, draft, describe)
  const synced = [...active.values()].filter(item => item.scope === 'open')
  return <Modal open onClose={close} title="新建终端快捷键" closeLabel="关闭" footer={<>
    <Button onClick={() => setDraft(defaultKeys)}>恢复默认</Button>
    <Button variant="outline" onClick={close}>取消</Button>
    <Button variant="primary" onClick={() => { save(draft); close() }}>保存</Button>
  </>}>
    <div className="dgt-settings">
      {settings.choices.map(({ kind, name }) => <label key={kind}>{name}
        <input value={draft[kind] ?? ''} spellCheck={false} placeholder="留空禁用"
          onChange={event => setDraft({ ...draft, [kind]: event.target.value })} />
      </label>)}
      <div>以上按键在收起时也可新建。终端聚焦时，Alt + ← / ↑ 切到上一个，Alt + → / ↓ 切到下一个。</div>
      {synced.length > 0 && <strong>Windows Terminal · 展开时</strong>}
      {synced.map(({ action, label }) => <div key={label}>{label} · {settings.choices.find(c => c.kind === action)?.name}</div>)}
      {notes.map((note, index) => <div key={index} role="status">{note}</div>)}
    </div>
  </Modal>
}

function Panel({ useTheme, useCommands, useFixedCommands, describe, project }) {
  const root = useRef()
  const connection = useRef()
  const [layout, setLayout] = useState(loadLayout)
  const [online, setOnline] = useState(false)
  const [tabs, setTabs] = useState([])
  const [settings, setSettings] = useState()
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const theme = useTheme(value => value)
  const commands = useCommands(value => value)
  const fixed = useFixedCommands(value => value)
  const choices = settings?.choices ?? []
  const { open, height, position } = layout
  const selected = tabs.find(tab => tab.id === layout.id) ?? tabs[0]
  const vertical = position === 'left' || position === 'right'
  const keys = useMemo(() => resolveKeys(settings, layout.keys, describe), [settings, layout.keys, describe, commands, fixed])
  const change = patch => setLayout(previous => ({ ...previous, ...patch }))

  useEffect(() => {
    try { localStorage.setItem(storeKey, JSON.stringify(layout)) } catch { /* 禁用存储时仍可使用当前窗口。 */ }
  }, [layout])
  useEffect(() => {
    const socket = connect(message => {
      switch (message.type) {
        case 'connected': setOnline(true); setError(''); break
        case 'offline': setOnline(false); break
        case 'roster': setTabs(message.tabs); break
        case 'created': change({ id: message.id, open: true }); break
        case 'preferences': setSettings(message); break
        case 'error': setError(message.message); break
      }
    })
    connection.current = socket
    return () => socket.dispose()
  }, [])

  function create(kind) {
    setEditing(false)
    setError('')
    change({ open: true })
    connection.current.send({ type: 'new', kind, project: project() })
  }
  function select(id) {
    setEditing(false)
    setError('')
    change({ id, open: true })
    if (id === selected?.id) root.current.querySelector('.xterm-helper-textarea')?.focus()
  }
  useEffect(() => {
    function handle(event) {
      if (editing || !online || !settings || document.querySelector('[aria-modal="true"]:not([hidden]),dialog[open]')) return
      const action = matchKey(event, keys, open, root.current.contains(event.target))
      if (!action) return
      const switching = action === 'prevTab' || action === 'nextTab'
      if (switching && tabs.length < 2) return
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      if (switching) {
        const index = tabs.indexOf(selected) + (action === 'prevTab' ? -1 : 1)
        select(tabs[(index + tabs.length) % tabs.length].id)
      } else create(action)
    }
    // xterm 在目标元素内处理按键，必须先在捕获阶段排除已绑定的组合。
    window.addEventListener('keydown', handle, true)
    return () => window.removeEventListener('keydown', handle, true)
  }, [keys, online, settings, tabs, selected, open, editing, project])

  function resize(event) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    change({ height: Math.min(window.innerHeight * 0.8, Math.max(132, window.innerHeight - event.clientY)) })
  }

  const appearance = choices.find(choice => choice.kind === selected?.kind)?.appearance
  const displayError = error || (!online && open ? '正在连接终端…' : '')
  return <section ref={root} className="dgt" data-position={position} data-open={open}
    aria-label="全局终端" style={open ? { height } : undefined}>
    {open && <div className="dgt-resize" role="separator" aria-label="调整终端高度" aria-orientation="horizontal"
      onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)} onPointerMove={resize} />}
    <div className="dgt-bar">
      <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => {
        change({ open: !open })
        setEditing(false)
      }}><span aria-hidden="true">{open ? '⌄' : '⌃'}</span> 终端{tabs.length > 0 && ' (' + tabs.length + ')'}</Button>
      {choices.map(({ kind, name }) => {
        const labels = [...keys.active.values()].filter(binding => binding.action === kind).map(binding => binding.label)
        return <Button key={kind} variant="ghost" size="sm" disabled={!online} title={['新建 ' + name, ...labels].join(' · ')}
          icon={<IconPlusOutlineRegular size={14} />} onClick={() => create(kind)}>{name}</Button>
      })}
      <span className="dgt-space" />
      {open && <select aria-label="标签栏位置" value={position} onChange={event => change({ position: event.target.value })}>
        {Object.entries(positions).map(([value, label]) => <option key={value} value={value}>标签在{label}</option>)}
      </select>}
      <Button variant="ghost" size="sm" disabled={!settings} title={keys.notes.join('\n')} onClick={() => setEditing(!editing)}>快捷键</Button>
    </div>
    {editing && <KeySettings local={layout.keys} settings={settings} describe={describe}
      save={keys => change({ keys })} close={() => setEditing(false)} />}
    {open && <>
      {displayError && <div className="dgt-message" role="status">{displayError}
        {error && <button onClick={() => { connection.current.attach(); setError('') }}>重新连接</button>}</div>}
      <div className="dgt-body">
        {tabs.length > 0 && <div className="dgt-tabs" role="tablist" aria-orientation={vertical ? 'vertical' : 'horizontal'}>
          {tabs.map((tab, index) => <div key={tab.id} className="dgt-item" data-current={tab === selected}>
            <button role="tab" aria-selected={tab === selected} title={tab.cwd} onClick={() => select(tab.id)}
              ref={node => { if (node && tab === selected) node.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }}>
              {index + 1} · {tab.title}{tab.state !== 'running' && ' (已退出)'}</button>
            <button aria-label={'关闭终端 ' + (index + 1)} onClick={() => connection.current.send({ type: 'close', id: tab.id })}>
              <IconCloseOutlineRegular size={13} /></button>
          </div>)}
        </div>}
        <div className="dgt-pane">
          {!selected && online && <div className="dgt-empty">选择上方的终端类型新建标签</div>}
          {selected && online && <Screen key={selected.id} connection={connection.current} tab={selected} appearance={appearance} theme={theme} />}
          {selected && selected.state !== 'running' && <div className="dgt-message">终端已退出 · {selected.exitCode ?? '启动失败'}</div>}
        </div>
      </div>
    </>}
  </section>
}

/** 新建时才读取当前会话的项目，浏览历史或切换工作区不会影响既有 shell。 */
function currentProject(ctx) {
  const { ids, byId } = ctx.sessions.list.getSnapshot()
  const id = ids.find(id => byId[id]?.retainedBy?.mainView > 0)
  if (id === undefined) return
  return ctx.workspaces.list.getSnapshot().items.find(workspace => workspace.sessionIds.includes(id))?.path ?? byId[id]?.cwd
}

/** 将面板固定在根布局的底行，不占用或移动原生侧栏。 */
export function apply(ctx) {
  ctx.slots.inject('shell.bottom', () => {
    if (ctx.slots.entries('shell.bottom').length) {
      ctx.logger.warn('全局终端无法显示，底部面板已被其他插件占用')
      return
    }
    return ctx.slots.register({
      name: 'shell.bottom',
      inject: () => ({
        hooks: { commands: ctx.shortcuts.catalog, fixedCommands: ctx.shortcuts.fixedCatalog },
        describe: binding => ctx.shortcuts.describeBinding(binding),
        project: () => currentProject(ctx),
      }),
    }, Panel)
  })
}

import { useState, useSyncExternalStore } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { defaultKeys, resolveKeys } from './keys.js'

const pkgName = 'dsh-global-terminal'
const storeKey = 'dsh-global-terminal.layout'
const positions = { top: '上', bottom: '下', left: '左', right: '右' }
const defaultChoices = [{ kind: 'pwsh', name: 'PowerShell 7' }, { kind: 'wsl', name: 'WSL' }]
const initial = { open: false, height: 300, width: 180 }

function loadLayout() {
  try {
    const { open, height, width, id } = JSON.parse(localStorage.getItem(storeKey)) ?? {}
    return { open: open ?? initial.open, height: height ?? initial.height, width: width ?? initial.width, id }
  } catch { return initial }
}

/** 浏览器只保存当前终端和面板状态，不读取旧快捷键和标签位置。 */
export function createLayoutStore() {
  let state = { layout: loadLayout(), settings: undefined }
  const listeners = new Set()
  const notify = () => { for (const listener of listeners) listener() }
  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot() {
      return state
    },
    changeLayout(patch) {
      const next = typeof patch === 'function' ? patch(state.layout) : { ...state.layout, ...patch }
      if (next === state.layout) return
      state = { ...state, layout: next }
      try { localStorage.setItem(storeKey, JSON.stringify(next)) } catch { /* 禁用存储时仍可使用当前窗口。 */ }
      notify()
    },
    setSettings(settings) {
      if (settings === state.settings) return
      state = { ...state, settings }
      notify()
    },
  }
}

export function PositionSelect({ value, change, disabled }) {
  return <select disabled={disabled} aria-label="标签栏位置" value={value} onChange={event => change(event.target.value)}>
    {Object.entries(positions).map(([key, label]) => <option key={key} value={key}>标签在{label}</option>)}
  </select>
}

// 弹窗和详情页共用按字段编辑的草稿。其他终端修改未编辑字段时立即跟随。
export function TerminalSettings({ form, settings, describe, close }) {
  const snapshot = useSyncExternalStore(fn => form.subscribe(fn), () => form.getSnapshot())
  const [edited, setEdited] = useState({})
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')
  const choices = settings?.choices ?? defaultChoices
  const value = { ...defaultKeys, position: 'top', settingsPath: '', ...snapshot.value, ...edited }
  const { active, notes } = resolveKeys(settings,
    Object.fromEntries(Object.keys(defaultKeys).map(key => [key, value[key]])), describe)
  const synced = [...active.values()].filter(item => item.scope === 'open')
  const disabled = saving || !snapshot.writable || snapshot.status !== 'ready'
  function edit(fields) {
    setStatus('')
    setEdited(previous => {
      const next = { ...previous, ...fields }
      for (const key of Object.keys(fields)) if (next[key] === snapshot.value[key]) delete next[key]
      return next
    })
  }
  async function save() {
    setSaving(true)
    setStatus('')
    try {
      const ops = Object.entries(edited).map(([key, value]) => ({ op: 'set', path: [key], value }))
      if (ops.length && !await form.mutate(ops)) return setStatus('保存失败')
      setEdited({})
      if (close) close()
      else setStatus('已保存')
    } catch {
      setStatus('保存失败')
    } finally {
      setSaving(false)
    }
  }
  const fields = <div className="dgt-settings">
    {!close && <label>Windows Terminal 配置路径
      <input value={value.settingsPath} disabled={disabled} onChange={event => edit({ settingsPath: event.target.value })}
        placeholder="留空自动查找 settings.json" spellCheck={false} />
    </label>}
    <label>标签栏位置<PositionSelect disabled={disabled} value={value.position} change={position => edit({ position })} /></label>
    {[{ kind: 'toggle', name: '展开、聚焦或收起终端' }, ...choices].map(({ kind, name }) => <label key={kind}>{name}
      <input value={value[kind]} disabled={disabled} spellCheck={false} placeholder="留空禁用"
        onChange={event => edit({ [kind]: event.target.value })} />
    </label>)}
    <div>收起时也能用新建键。终端聚焦时，Alt + ← / ↑ 切到上一个，Alt + → / ↓ 切到下一个。</div>
    {synced.length > 0 && <strong>Windows Terminal · 展开时</strong>}
    {synced.map(({ action, label }) => <div key={label}>{label} · {choices.find(c => c.kind === action)?.name}</div>)}
    {notes.map((note, index) => <div key={index} role="status">{note}</div>)}
    {status && <span role="status">{status}</span>}
  </div>
  const buttons = <>
    <Button disabled={disabled} onClick={() => edit(defaultKeys)}>恢复默认快捷键</Button>
    {close && <Button variant="outline" onClick={close}>取消</Button>}
    <Button variant="primary" disabled={disabled} onClick={save}>保存</Button>
  </>
  return close
    ? <Modal open onClose={close} title="终端设置" closeLabel="关闭" footer={buttons}>{fields}</Modal>
    : <div className="dgt-plugin-settings">{fields}<div className="dgt-plugin-actions">{buttons}</div></div>
}

function PluginSettings({ view, useTerminalState, useCommands, useFixedCommands, terminalForm, describe }) {
  const settings = useTerminalState(value => value.settings)
  useCommands(value => value)
  useFixedCommands(value => value)
  return view === 'summary' ? null : <TerminalSettings form={terminalForm} settings={settings} describe={describe} />
}

/** 独立安装挂到 `plugins.bundle.config`，作为 DSH Workspace 组件时挂到 `plugins.row.config`。 */
export function registerPluginSettings(ctx, store, terminalForm) {
  ctx.slots.inject('plugins.bundle.config', () => {
    const fork = ctx.inject(['remote', 'remote.pluginManager'], async child => {
      let active = true
      child.effect(() => () => { active = false })
      let owner
      if (child.remote?.pluginManager?.listBundles) {
        const bundles = await child.remote.pluginManager.listBundles({ names: ['@lingsamuel/dsh-workspace', 'dsh-workspace'] })
        if (!active) return
        if (bundles.ok) {
          owner = bundles.value.find(pkg => pkg.enabled && pkg.rows.some(row => row.rowId === pkgName && row.moduleName === pkgName))
        }
      }
      child.slots.register({
        name: owner ? 'plugins.row.config' : 'plugins.bundle.config',
        key: owner ? owner.name + '#' + pkgName : pkgName,
        inject: () => ({
          hooks: {
            terminalState: store,
            commands: ctx.shortcuts.catalog,
            fixedCommands: ctx.shortcuts.fixedCatalog,
          },
          // 组件详情的 form 由宿主提供，只有快照和写入方法。沿用面板可订阅的表单。
          terminalForm,
          describe: binding => ctx.shortcuts.describeBinding(binding),
        }),
      }, PluginSettings)
    })
    return () => fork.dispose()
  })
}

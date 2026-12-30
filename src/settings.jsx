import { useEffect, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { defaultKeys, resolveKeys } from './keys.js'

const pkgName = 'dsh-global-terminal'
const storeKey = 'dsh-global-terminal.layout'
const positions = { top: '上', bottom: '下', left: '左', right: '右' }
const defaultChoices = [{ kind: 'pwsh', name: 'PowerShell 7' }, { kind: 'wsl', name: 'WSL' }]
const initial = { open: false, position: 'top', height: 300, width: 180, keys: defaultKeys }

function loadLayout() {
  try {
    const saved = JSON.parse(localStorage.getItem(storeKey))
    return { ...initial, ...saved, keys: { ...defaultKeys, ...saved?.keys } }
  } catch { return initial }
}

/** 面板与 DSH 插件设置页共用布局和快捷键快照，任一处保存立即同步。 */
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

export function PositionSelect({ value, change }) {
  return <select aria-label="标签栏位置" value={value} onChange={event => change(event.target.value)}>
    {Object.entries(positions).map(([key, label]) => <option key={key} value={key}>标签在{label}</option>)}
  </select>
}

function SettingsFields({ draft, setDraft, position, setPosition, settings, describe, pathField }) {
  const choices = settings?.choices ?? defaultChoices
  const { active, notes } = resolveKeys(settings, draft, describe)
  const synced = [...active.values()].filter(item => item.scope === 'open')
  return <div className="dgt-settings">
    {pathField}
    <label>标签栏位置<PositionSelect value={position} change={setPosition} /></label>
    {[{ kind: 'toggle', name: '展开、聚焦或收起终端' }, ...choices].map(({ kind, name }) => <label key={kind}>{name}
      <input value={draft[kind] ?? ''} spellCheck={false} placeholder="留空禁用"
        onChange={event => setDraft({ ...draft, [kind]: event.target.value })} />
    </label>)}
    <div>收起时也能用新建键。终端聚焦时，Alt + ← / ↑ 切到上一个，Alt + → / ↓ 切到下一个。</div>
    {synced.length > 0 && <strong>Windows Terminal · 展开时</strong>}
    {synced.map(({ action, label }) => <div key={label}>{label} · {choices.find(c => c.kind === action)?.name}</div>)}
    {notes.map((note, index) => <div key={index} role="status">{note}</div>)}
  </div>
}

export function TerminalSettings({ layout, settings, describe, save, close }) {
  const [draft, setDraft] = useState(layout.keys)
  const [position, setPosition] = useState(layout.position)
  return <Modal open onClose={close} title="终端设置" closeLabel="关闭" footer={<>
    <Button onClick={() => setDraft(defaultKeys)}>恢复默认快捷键</Button>
    <Button variant="outline" onClick={close}>取消</Button>
    <Button variant="primary" onClick={() => { save({ keys: draft, position }); close() }}>保存</Button>
  </>}>
    <SettingsFields {...{ draft, setDraft, position, setPosition, settings, describe }} />
  </Modal>
}

function PluginSettings({ view, useTerminalState, useCommands, useFixedCommands, useHostConfig, describe, saveLayout, saveSettingsPath }) {
  const { layout, settings } = useTerminalState(value => value)
  useCommands(value => value)
  useFixedCommands(value => value)
  const hostConfig = useHostConfig(value => value)
  const [draft, setDraft] = useState(layout.keys)
  const [position, setPosition] = useState(layout.position)
  const [settingsPath, setSettingsPath] = useState('')
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')

  useEffect(() => {
    setDraft(layout.keys)
    setPosition(layout.position)
  }, [layout.keys, layout.position])
  useEffect(() => {
    if (hostConfig.status === 'ready') setSettingsPath(hostConfig.value?.settingsPath ?? '')
  }, [hostConfig.status, hostConfig.value?.settingsPath])

  if (view === 'summary') return null

  const pathReady = hostConfig.status === 'ready'
  const pathWritable = pathReady && hostConfig.writable
  const pathChanged = pathWritable && settingsPath !== (hostConfig.value?.settingsPath ?? '')

  async function save() {
    setSaving(true)
    setStatus('')
    try {
      saveLayout({ keys: draft, position })
      if (pathChanged && !await saveSettingsPath(settingsPath)) {
        setStatus('无法保存 Windows Terminal 配置路径')
        return
      }
      setStatus('已保存')
    } catch {
      setStatus('保存失败')
    } finally {
      setSaving(false)
    }
  }

  return <div className="dgt-plugin-settings">
    <SettingsFields {...{ draft, setDraft, position, setPosition, settings, describe }}
      pathField={pathReady && <label>Windows Terminal 配置路径
        <input value={settingsPath} disabled={!pathWritable || saving} spellCheck={false}
          placeholder="留空自动查找 settings.json"
          onChange={event => setSettingsPath(event.target.value)} />
      </label>} />
    <div className="dgt-plugin-actions">
      <Button disabled={saving} onClick={() => setDraft(defaultKeys)}>恢复默认快捷键</Button>
      <Button variant="primary" disabled={saving} onClick={() => { void save() }}>保存</Button>
      {status && <span role="status">{status}</span>}
    </div>
  </div>
}

/** 独立安装挂到 `plugins.bundle.config`，作为 DSH Workspace 组件时挂到 `plugins.row.config`。 */
export function registerPluginSettings(ctx, store) {
  ctx.slots.inject('plugins.bundle.config', () => {
    const fork = ctx.inject(['remote', 'remote.pluginManager', 'configForms'], async child => {
      let active = true
      child.effect(() => () => { active = false })
      let owner
      if (child.remote?.pluginManager?.listBundles) {
        const bundles = await child.remote.pluginManager.listBundles({ names: ['dsh-workspace'] })
        if (!active) return
        if (bundles.ok) {
          owner = bundles.value.find(pkg => pkg.enabled && pkg.rows.some(row => row.rowId === pkgName && row.moduleName === pkgName))
        }
      }
      const form = child.configForms.get(pkgName)
      child.slots.register({
        name: owner ? 'plugins.row.config' : 'plugins.bundle.config',
        key: owner ? owner.name + '#' + pkgName : pkgName,
        inject: () => ({
          hooks: {
            terminalState: store,
            commands: ctx.shortcuts.catalog,
            fixedCommands: ctx.shortcuts.fixedCatalog,
            hostConfig: form,
          },
          describe: binding => ctx.shortcuts.describeBinding(binding),
          saveLayout: patch => store.changeLayout(patch),
          saveSettingsPath: value => form.set('settingsPath', value),
        }),
      }, PluginSettings)
    })
    return () => fork.dispose()
  })
}

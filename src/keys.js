import { keyName } from './profiles.js'

export const defaultKeys = { toggle: 'alt+`', pwsh: 'alt+1', wsl: 'alt+2' }
const arrows = { left: 'prevTab', up: 'prevTab', right: 'nextTab', down: 'nextTab' }
const names = { tab: 'Tab', enter: 'Enter', space: 'Space', '`': 'Backquote', backquote: 'Backquote', comma: 'Comma', period: 'Period' }
const reserved = new Set(['ctrl+t', 'ctrl+shift+t', 'ctrl+n', 'ctrl+shift+n', 'ctrl+w', 'ctrl+shift+w', 'ctrl+tab', 'ctrl+shift+tab', 'ctrl+l', 'alt+f4'].map(keyName))

function physical(key) {
  if (key in arrows) return 'Arrow' + key[0].toUpperCase() + key.slice(1)
  if (/^[a-z]$/u.test(key)) return 'Key' + key.toUpperCase()
  if (/^\d$/u.test(key)) return 'Digit' + key
  if (/^f\d+$/u.test(key)) return key.toUpperCase()
  return names[key]
}

function showKey(key) {
  return key.replace(/^alt\+ctrl\+/u, 'ctrl+alt+').split('+').map(k =>
    ({ ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', left: '←', right: '→', up: '↑', down: '↓' })[k] ?? k.toUpperCase()).join('+')
}

/** 复用 DSH 的命令和固定键冲突判定。网页不能枚举扩展或操作系统占用，只能在收到事件时执行。 */
export function resolveKeys(settings, local, describe) {
  const active = new Map()
  const notes = []
  const add = (raw, action, scope) => {
    if (!raw) return
    const key = keyName(raw)
    const parts = key.split('+')
    const code = physical(parts.pop())
    const modifiers = parts.map(k => k === 'ctrl' ? 'control' : k)
    const warn = message => notes.push(showKey(key) + ' · ' + message)
    if (!code || !modifiers.some(m => m === 'alt' || m === 'control') || modifiers.some(m => !['control', 'alt', 'shift'].includes(m))
      || new Set(modifiers).size !== modifiers.length) {
      return warn('不支持这个组合')
    }
    const signature = [code, ...modifiers.sort()].join('+')
    const existing = active.get(signature)
    if (existing) {
      if (existing.action !== action) warn('插件内已有绑定')
      return
    }
    let conflicts
    try { conflicts = describe({ code, modifiers }).conflicts } catch { return warn('DSH 无法识别') }
    if (conflicts.length) return warn('DSH 已占用')
    if (reserved.has(key)) {
      warn('浏览器可能优先处理')
      if (scope !== 'open') return
    }
    active.set(signature, { action, scope, label: showKey(key) })
  }
  for (const [direction, action] of Object.entries(arrows)) add('alt+' + direction, action, 'terminal')
  for (const [action, key] of Object.entries(local)) add(key, action, 'page')
  for (const [key, action] of Object.entries(settings?.bindings ?? {})) {
    add(key, action, action === 'pwsh' || action === 'wsl' ? 'open' : 'terminal')
  }
  return { active, notes }
}

/** 焦点在其他输入区时保留浏览器导航，不把终端切换事件泄漏给 shell。 */
export function matchKey(event, keys, open, focused) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.metaKey || event.getModifierState?.('AltGraph')) return
  const signature = [event.code, event.altKey && 'alt', event.ctrlKey && 'control', event.shiftKey && 'shift'].filter(Boolean).join('+')
  const binding = keys.active.get(signature)
  if (binding?.scope === 'terminal' && (!open || !focused)) return
  if (binding?.scope === 'open' && !open) return
  return binding?.action
}

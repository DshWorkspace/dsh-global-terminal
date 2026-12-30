// 只解析新建和切换标签。Windows Terminal 的动作可能和按键分开保存，未覆盖的默认键仍然有效。
const builtins = new Map([
  ['newtab', 'newTab'], ['prevtab', 'prevTab'], ['nexttab', 'nextTab'],
])
const defaults = new Map([
  ['ctrl+shift+t', { action: 'newTab' }],
  ['ctrl+tab', { action: 'nextTab' }],
  ['ctrl+shift+tab', { action: 'prevTab' }],
])

function command(value, actions) {
  if (typeof value === 'object') return value
  if (typeof value !== 'string') return
  if (actions.has(value)) return actions.get(value)
  const name = builtins.get(value.replace(/^Terminal\./iu, '').toLowerCase())
  if (name) return { action: name }
}

export function keyName(value) {
  const parts = value.toLowerCase().replaceAll(' ', '').replace('control+', 'ctrl+').split('+')
  const key = parts.pop()
  return [...parts.sort(), key].join('+')
}

function bindingsOf(settings) {
  const actions = new Map()
  const bindings = new Map([...defaults].map(([key, value]) => [keyName(key), value]))
  for (const item of settings.actions ?? []) {
    if (item?.id) actions.set(item.id, command(item.command, actions))
  }
  for (const item of [...(settings.actions ?? []), ...(settings.keybindings ?? [])]) {
    if (!item?.keys) continue
    const action = command(item.command ?? item.id, actions)
    for (const key of [item.keys].flat()) {
      if (typeof key !== 'string') continue
      if (action) bindings.set(keyName(key), action)
      else bindings.delete(keyName(key))
    }
  }
  return bindings
}

function kindOf(profile) {
  if (profile.elevate) return
  if (['Windows.Terminal.Wsl', 'Microsoft.WSL'].includes(profile.source) || /(?:^|[\\/"\s])wsl(?:\.exe)?(?:["\s]|$)/iu.test(profile.commandline)) return 'wsl'
  if (profile.source === 'Windows.Terminal.PowershellCore' || /(?:^|[\\/"\s])pwsh(?:\.exe)?(?:["\s]|$)/iu.test(profile.commandline)
    || /^PowerShell( 7)?$/iu.test(profile.name)) return 'pwsh'
}

function find(list, id) {
  return typeof id === 'string' && list.find(p => p.name === id || p.guid?.toLowerCase() === id.toLowerCase())
}

/** Windows Terminal 的 font.face 允许给名称加引号，反斜杠转义下一个字符。 */
export function profileFonts(face = '') {
  const names = []
  let name = ''
  let quote = ''
  let space = false
  // 转义字符作为整体处理，只有引号外的逗号和空格参与分隔。
  for (const [token, escaped] of face.matchAll(/\\(.)|./gsu)) {
    if (token === quote) {
      quote = ''
    } else if (!quote && (token === '"' || token === "'")) {
      quote = token
    } else if (!quote && token === ',') {
      if (name) names.push(name)
      name = ''
      space = false
    } else if (!quote && token === ' ') {
      space = Boolean(name)
    } else {
      if (space) name += ' '
      name += escaped ?? token
      space = false
    }
  }
  if (name && !quote) names.push(name)
  return names
}

/** 只投影受支持的普通 shell，保留原始可见索引，不能误将管理员配置当作普通终端启动。 */
export async function profilesOf(source) {
  const settings = source?.settings ?? {}
  const list = (Array.isArray(settings.profiles) ? settings.profiles : settings.profiles?.list ?? []).filter(p => p && !p.hidden)
  const preferred = find(list, settings.defaultProfile)
  const chosen = new Map()
  for (const profile of list) {
    const kind = kindOf(profile)
    if (kind && (!chosen.has(kind) || profile === preferred)) chosen.set(kind, profile)
  }
  const profiles = {}
  for (const [kind, name] of [['pwsh', 'PowerShell 7'], ['wsl', 'WSL']]) {
    const profile = chosen.get(kind)
    const appearance = profile && {
      ...await source.appearance(profile.guid ?? profile.name),
      intenseTextStyle: profile.intenseTextStyle ?? settings.profiles?.defaults?.intenseTextStyle,
    }
    profiles[kind] = {
      name: profile?.name ?? name, appearance,
      directory: profile?.startingDirectory ?? settings.profiles?.defaults?.startingDirectory,
    }
  }
  const bindings = {}
  for (const [key, action] of bindingsOf(settings)) {
    if (action.action === 'prevTab' || action.action === 'nextTab') bindings[key] = action.action
    if (action.action !== 'newTab' || action.commandline || action.elevate) continue
    const target = action.profile != null ? find(list, action.profile)
      : action.index != null ? list[action.index] : preferred
    const kind = target ? kindOf(target) : undefined
    if (kind && target === chosen.get(kind)) bindings[key] = kind
    else if (action.profile == null && action.index == null && !preferred) bindings[key] = 'wsl'
  }
  // WT 将空白独立视为边界。显式空串也要传入空格，否则 xterm 会恢复自己的默认标点。
  const delimiters = settings.wordDelimiters ?? " /\\()\"'-.,:;<>~!@#$%^&*|+=[]{}?│"
  const wordSeparator = delimiters.includes(' ') ? delimiters : ' ' + delimiters
  return { profiles, bindings, wordSeparator }
}

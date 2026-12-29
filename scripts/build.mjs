import { execFileSync } from 'node:child_process'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import pkg from '../package.json' with { type: 'json' }

const sync = resolve(process.env.DSH_TERMINAL_SYNC ?? '../dsh-auto-terminal')
const sidebar = 'node_modules/@deepseek-ai/dsh-client-ui-sidebar-terminal/src/client'
await mkdir('dist', { recursive: true })
await cp('src/shell', 'dist/shell', { recursive: true })
await mkdir('.runtime', { recursive: true })

// 使用已维护的 ANSI/OSC 补丁。只在构建目录内处理主题文件，不修改依赖或宿主侧栏。
await mkdir('.runtime/src/client', { recursive: true })
const theme = '.runtime/src/client/terminal-theme.ts'
await writeFile(theme, await readFile(join(sidebar, 'terminal-theme.ts')))
execFileSync('git', ['apply', '--no-index', '-p4', '--directory=.runtime', '--include=.runtime/src/client/terminal-theme.ts',
  join(sync, 'patches/dsh-terminal-profile.patch')])

// 仅为全局终端分离订阅和输入权，保留 DSH 的快照、输入排序和背压处理。
const controller = '@deepseek-ai/dsh-api-terminal-controller/src'
await cp(join('node_modules', controller), '.runtime/controller', { recursive: true })
execFileSync('git', ['apply', '--no-index', '--directory=.runtime/controller', 'patches/terminal-focus.patch'])

await build({
  entryPoints: ['src/host.js'], outfile: 'dist/host.js', bundle: true, format: 'esm', platform: 'node',
  external: [...Object.keys(pkg.dependencies), '@deepseek-ai/dsh-app-boot'],
  alias: { [controller]: resolve('.runtime/controller'), 'dsh-terminal-sync/windows-terminal': join(sync, 'src/windows-terminal.js') },
  nodePaths: [resolve('node_modules')],
})
// 在独立样式表内保留 DSH 的 .screen 和光标动画名，不将 xterm 规则注册到整页。
await build({
  entryPoints: ['src/screen.css'], outfile: '.runtime/screen.txt', bundle: true,
  loader: { '.module.css': 'global-css' },
})
const client = await build({
  entryPoints: ['src/client.jsx'], outfile: 'dist/client.js', bundle: true, format: 'cjs',
  platform: 'browser', jsx: 'automatic', write: false, external: pkg.dsh.client.external,
  // 旧版 WebView 没有 Uint8Array.fromBase64，让 esbuild 生成兼容的二进制资源解码。
  target: 'es2022', loader: { '.otf': 'binary' },
  alias: { 'terminal-theme': resolve(theme), 'screen-styles': resolve('.runtime/screen.txt') },
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(pkg.name)},factory:(require)=>{const module={exports:{}};` },
  footer: { js: 'return module.exports;}' },
})
const [js, css] = ['js', 'css'].map(ext => client.outputFiles.find(file => file.path.endsWith('.' + ext)).text)
await writeFile('dist/client.js', js + `,meta:()=>({stylesheets:{'client.css':{text:()=>${JSON.stringify(css)}}}})});\n`)
const licenses = ['@deepseek-ai/dsh-api-terminal-controller', '@deepseek-ai/dsh-client-ui-sidebar-terminal',
  '@deepseek-ai/dsh-deque', '@deepseek-ai/dsh-error', '@deepseek-ai/dsh-lazy-require',
  '@deepseek-ai/dsh-typert-protocol', '@deepseek-ai/dsh-util-values', '@deepseek-ai/dsh-util-workspace-path',
  '@xterm/addon-fit', '@xterm/xterm']
const notices = await Promise.all(licenses.map(async name =>
  name + '\n' + await readFile(join('node_modules', name, 'LICENSE'), 'utf8')))
notices.push(await readFile(join(sync, 'LICENSE-WINDOWS-TERMINAL'), 'utf8'))
notices.push('PowerlineSymbols.otf\n' + await readFile('assets/LICENSE-PowerlineSymbols', 'utf8'))
await writeFile('dist/THIRD-PARTY-LICENSES.txt', notices.join('\n'))

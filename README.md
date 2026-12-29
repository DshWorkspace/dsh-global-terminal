# <img src="assets/global-terminal-icon.svg" width="30" height="30" alt=""> dsh-global-terminal

在 DeepSeek Harness Web 底部使用 PowerShell 7 和 WSL。切换项目、聊天或重新打开网页，标签里的进程和工作目录都会保留，直到关闭标签、退出 shell 或 DSH 服务停止。shell 退出后自动移除标签。

- 按 **Alt + 反引号** 展开底栏，优先选中当前项目的空闲终端。全部忙时保持原标签，没有匹配时按项目目录新建。最后一个终端关闭后自动收起。
- 搭配新版 `dsh-enhanced-files`，可从侧栏目录直接在底栏新建并选中终端。
- 底栏位于主内容区，保留两侧栏的完整高度。标签可放在四边，横排自动换行，竖排可拖动排序和调宽。
- 标签默认显示当前目录名，执行命令时显示命令。悬停可看完整路径和忙闲状态。双击可重命名，清空恢复自动标题，中键关闭终端。
- 默认用 `Alt+1` 新建 PowerShell，`Alt+2` 新建 WSL。终端聚焦时，`Alt+←/↑` 切到上一个标签，`Alt+→/↓` 切到下一个。
- 只读同步 Windows Terminal 的字体、配色和新建、切换标签的快捷键。浏览器保留键可能无法使用。
- 手机端提供 Tab、方向键、Esc 和 Ctrl+C，可最大化、单指回看输出、横滑查看标签。内置 Powerline 符号补齐提示符。
- 可独立安装，也可与 `dsh-terminal-sync` 并用。底栏和侧栏各自保留字体、背景及程序设置的颜色。

适用于 WSL 中的 DSH Web **0.3.x** 和 **0.4.x**。已用 Chromium 和 Firefox 验证 **0.3.0-rc.2** 和 **0.4.0-rc.1**，另在 **0.3.0-rc.2** 上验证过 Windows Edge。手机布局在这两个 DSH 版本上用 Chromium 触摸模拟验证，在 **0.4.0-rc.1** 上另用 Android 16 模拟器验证。

[安装与使用](manual/安装指南.md)

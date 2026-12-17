# dsh-global-terminal

在 DeepSeek Harness Web 底部使用 PowerShell 7 和 WSL。切换项目、聊天或重新打开网页，标签里的进程和工作目录都会保留，直到关闭标签、退出 shell 或 DSH 服务停止。shell 退出后自动移除标签。

- 按 **Alt + 反引号** 开关底栏。首次打开时，Windows 盘上的项目用 PowerShell 7，WSL 目录用当前发行版的 shell。
- 底栏位于主内容区，保留两侧栏的完整高度。标签可放在四边，横排自动换行，竖排可拖动排序和调宽。
- 标签显示正在执行的命令。双击可重命名，清空恢复自动标题，中键关闭终端。
- 默认用 `Alt+1` 新建 PowerShell，`Alt+2` 新建 WSL。终端聚焦时，`Alt+←/↑` 切到上一个标签，`Alt+→/↓` 切到下一个。
- 只读同步 Windows Terminal 的字体、配色和新建、切换标签的快捷键。浏览器保留键可能无法使用。

已在 WSL 中的 DSH Web **0.3.0-rc.2** 和 Windows Edge 验证。

[安装与使用](manual/安装指南.md)

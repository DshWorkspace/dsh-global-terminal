# Deepseek Harness Plugin Development Rules

DSH (Deepseek Harness) 插件开发通用指南。

## 版本号规则

不得自行 bump 版本号。版本号由用户手动管理。

## 样式规则

尽可能复用 DSH 原生的样式设计，不得在非必要时自行发明新的样式表。特别是在插件的设置页选项里。

## 文档规则

文档需要尽可能简洁，包含一个简要描述功能的 `README.md` 和 `安装指南.md`。

README 内要包含插件验证测试过的版本。

文档不要包含用户不需要知道的内容（例如如何在 npm 上发布）。避免过度展示细节、代码变更原因、设计细节等。

## 本地插件安装与更新

- 在 WSL / Linux 安装单个本地 `.tgz` 或 `.tar.gz` 前，按目标 `DSH_HOME` 和 Profile 检查 Reinstall 包装入口 `${DSH_HOME:-$HOME/.dsh}/profiles/<profile>/dsh-plugin-reinstall/bin/dsh`。若可执行，优先用它的绝对路径替换 `dsh plugin --profile <profile> add <归档>` 开头的 `dsh`，无需改 PATH。
- 包装入口可在对应 DSH Web 在线时更新组合包内的同名组件，版本号可以不变。每次只传一个归档，可带 `--offline` 和 `--ignore-scripts`。独立插件和整包仍交给原生 dsh 处理。
- 若入口不存在，独立插件和整包可用原生 dsh。更新内嵌组件时请先核对「本地插件重装」的「命令行组件更新」开关。更新失败或结果不明时先核对安装状态，不自动改用原生命令重装。`DSH_REINSTALL_ALLOW_CONFLICT` 用于新增重复来源，未经用户明确要求不得使用。

## 自动化构建

DSH 插件项目需参考 [build.yaml](/home/lingsamuel/Projects/DSH_ChatGPT/.github/workflows/build.yml) 实现自动化构建与推送。

每次 push 都触发自动化 nightly 构建，每次新增 tag 都自动发布 GitHub Release 和 npm 版本。

## GitHub Release 更新说明

- 用户指定发布版本后，负责发版的 Agent 阅读上次发版以来的提交和实际变更，按插件编写面向用户的中文 Changelog。
- 将本版说明写入 `.github/releases/v<版本>.md`，与版本号变更一并提交。GitHub Actions 从发布标签对应的提交读取该文件，作为 GitHub Release 正文。
- 按「新增」「优化」「修复」「破坏性变更」分类，省略空分类。合并同一功能的多次迭代，说明用户能感知的变化，不逐条罗列提交。
- 略去对用户无影响的内部重构、测试、CI 和协作规则调整。涉及兼容性变化时，写明影响范围和升级注意事项。
- 发布标签触发构建时，工作流先检查本版更新说明。文件缺失或仅含空白时构建失败，GitHub Release 和 npm 均不发布。普通分支构建不要求更新说明。

## 发版验收

- 常规发版按用户指定的版本提交、打标签并推送分支和标签。推送成功即结束，不等待或复核 GitHub Actions。
- 首次发版（含首次验证 npm Trusted Publishing）或本次修改了构建工作流时，只核对 GitHub Actions 的标签、提交、作业结果和 GitHub Release 附件。
- npm 发布以工作流的发布作业结果为准。无需等待 npm 索引同步、下载比对 npm 包或复核来源证明。发布失败或用户明确要求排查时，按需检查相关环节。

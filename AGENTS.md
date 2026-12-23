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

## 自动化构建

DSH 插件项目需参考 [build.yaml](/home/lingsamuel/Projects/DSH_ChatGPT/.github/workflows/build.yml) 实现自动化构建与推送。

每次 push 都触发自动化 nightly 构建，每次新增 tag 都自动发布 GitHub Release 和 npm 版本。

## 发版验收

- 常规发版按用户指定的版本提交、打标签并推送分支和标签。推送成功即结束，不等待或复核 GitHub Actions。
- 首次发版（含首次验证 npm Trusted Publishing）或本次修改了构建工作流时，只核对 GitHub Actions 的标签、提交、作业结果和 GitHub Release 附件。
- npm 发布以工作流的发布作业结果为准。无需等待 npm 索引同步、下载比对 npm 包或复核来源证明。发布失败或用户明确要求排查时，按需检查相关环节。

# P14：分阶段停止与旧停止请求

日期：2026-11-13（Asia/Shanghai）。真实隐藏 Electron、Playwright CDP，以及独立开发 Auth、PostgreSQL、Realtime、MemoryCore 和模型。所有启动保持 `ORCA_BACKGROUND_LAUNCH=1`。

## 验证方式

`project-assistant-real-stop.spec.ts` 分别在提取背景与正文生成阶段，从客户端停止同一条“记住背景并生成方案”的请求，再点击重试。没有改写模型响应，也没有用 queued 状态代替实际阶段：

- 提取场景先看到 Preparing context，再通过 API 确认后台状态为 extracting，才点击停止。
- 正文场景等待 Generating，并轮询到后台已保存正文 checkpoint 后停止；最终数据库记录还必须包含非空正文片段。

停止之后核对背景版本、原消息、候选、正式方案和界面提示。重试创建同一 turn 下的第 2 次尝试；随后经真实 preload/API 发送一个指向第 1 次尝试的停止请求，要求返回 attempt-conflict，并继续等待第 2 次尝试完成。

旧停止请求由测试直接调用 preload，模拟迟到的旧命令；不是来自第二客户端界面，也不是客户端网络重放的证明。

## 写入核对

`client-turn-audit.ts` 只读检查本次随机测试项目：要求 loopback 数据库连接，并匹配项目 ID、完整名称、创建者、turn ID 和请求者。只读取该 turn 的尝试和事件，最多 5000 个事件，超过则失败；数据库管理连接不进入客户端配置。

最终必须只有两次尝试：第 1 次 cancelled、第 2 次 completed。旧尝试的最后一个事件必须是 cancelled；取消后不能再追加旧尝试事件。

提取阶段停止的旧尝试不能留下正文 checkpoint 或 context-saved，最终唯一保存回执来自第 2 次尝试。正文阶段停止则保留第 1 次尝试已经提交的背景和非空输出片段，重试后背景版本仍为 1，没有重复应用原消息。两种场景最终均只有一条用户消息、一条助手消息和一个正式方案，方案归属第 2 次尝试。

## 实际结果

首次两项均通过，合计 3.3 分钟；提取停止 1.2 分钟，正文停止 2.1 分钟。每项只做一次被测的显式重试，没有在意外失败后补跑请求。

- `Desktop stop extracting 814fbeef`：停止后背景 v0、正式方案 0、消息 1；重试后背景 v1。旧尝试没有保存回执或正文片段。
- `Desktop stop streaming 314b0e29`：停止前已读到正文 checkpoint 9，实际取消时为 checkpoint 13；此前新增片段属于取消生效前的正常输出。停止后背景 v1、正式方案 0、消息 1；界面同时显示背景已保存、输出未完成和重试入口。重试后背景仍为 v1。
- 两个旧停止请求均返回 attempt-conflict，新尝试最终完成。最终均只有一条用户消息和一条助手消息；两次尝试状态分别为 cancelled/completed。旧尝试最后事件为 cancelled，没有后续旧事件。

证据目录为 `.audit/project-assistant-client-private/runs/24c18a11dbbd4d699fdd77a242c1f2ae/`，保存四张截图、四份逐场景 JSON、`verified-stops.json` 和运行日志。已查看正文停止截图；逐场景 JSON 包含完整尝试/事件核对记录和实际方案。

Cloud typecheck、测试 fixture 的 Oxlint 与格式检查通过。改动质量门禁通过，39 个桌面改动文件无新增问题；`git diff --check` 通过。全量 E2E typecheck 仍有其他模块既有错误，本次测试和审计 fixture 没有类型错误。产品代码与部署在本轮没有变更。

## 边界

本检查覆盖 A15 的两个停止阶段及 A12 的旧停止请求保护。预算超限、模型限流、并发重试、相同 requestId 重放、服务重启和完整迟到故障矩阵仍需各自证据。它不代表整个 A12/A15 或完整 MVP 已通过。

复验命令见[客户端操作说明](../../infra/project-assistant/client-validation.md)。

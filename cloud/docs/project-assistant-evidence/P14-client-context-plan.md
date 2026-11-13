# P14：一条消息保存背景并生成方案

日期：2026-11-13（Asia/Shanghai）。真实隐藏 Electron、Playwright CDP，以及独立开发 Auth、PostgreSQL、Realtime、MemoryCore 和模型。所有客户端与测试保持 `ORCA_BACKGROUND_LAUNCH=1`。

## 首次运行发现的问题

`project-assistant-real-context-plan.spec.ts` 先通过客户端保存一个离线桌面范围，再从“生成方案”输入一条请求：明确把唯一背景替换为在线网页，先保存，再按新范围生成方案；未知的业务功能仅列为待确认问题。

首次三个语义轮次都没有背景保存回执。实际数据库仍是背景 v1，出现一个候选，方案也绑定 v1。随后保存故障场景同样生成了旧版本方案：请求没有进入正式背景保存路径，不能据此证明保存故障被触发。四次失败全部保留在 `.audit/project-assistant-client-private/runs/58f7b521a0c4492c8645e1c9894a7cf9/`，含日志、trace、截图和 `initial-database-evidence.json`。

根因是 `context-extraction.ts` 对整条消息检查“不确定”等词。虽然背景替换已经明确确认，末尾关于未知业务功能的独立句子仍让全部修改降为候选。模型正文可以理解新要求，但这不能替代真实保存和方案背景版本。

## 修改

自动保存仍要求模型判为明确决定、来源与新消息一致、内容是原消息中的精确连续片段。现在针对每个片段所在的句子检查确认与试探语义：其他句子里独立的待定事项不再撤销一个已确认事实。

同一事实重复出现、确认语句属于另一个事实、当前片段仍带试探语气、假设场景、全局禁止保存、指向前述决定的撤回，仍降为候选。一个 patch 混入未确认事实时，整组修改仍需人工确认。新增测试覆盖这些行为与一条包含引用背景和开放问题的真实请求。

这是一项保守文本规则和模型判断共同构成的防线，并非对任意自然语言的形式化证明；最终以应用保存回执、背景来源和生成快照为准。

## 保存故障证据

测试进程读取单独的数据库配置，验证随机测试项目的 ID、创建者与完整名称后，临时拒绝该项目的背景同步 outbox 插入。事务因此回滚，不会改变其他项目。数据库管理 URL 不进入 Electron 环境。

测试计数器使用本次专用 PostgreSQL sequence；sequence 的递增不会随事务回滚，只有命中该项目的实际保存才递增。验证要求命中一次，排除用网络失败或模型失败冒充保存故障。trigger、function、sequence 在 `finally` 中删除。故障解除后通过客户端显式重试，核对原消息不复制、背景保存到 v2、方案绑定 v2。

## 验证与部署

修复后的连续三个正常轮次和一个保存故障恢复场景全部通过（4 项，5.4 分钟），没有在意外失败后重跑请求。唯一一次显式重试属于保存故障的被测操作。

成功证据位于 `.audit/project-assistant-client-private/runs/a2ea29b5879d4a10973028420b827296/`，包含 9 张截图、6 份逐场景 JSON、`verified-rounds.json`、`fault-cleanup.json` 和运行日志。已查看保存回执截图及四份方案正文；旧桌面范围没有进入新的生成输入。三个正常项目分别为 `Desktop context plan round 1 f4f34303`、`round 2 35f89d3d`、`round 3 4313a141`；故障项目为 `Desktop context plan rejected save 224c2a9e`。

四个场景最终都只有一个背景条目，来源精确指向原消息；背景、方案和快照版本均为 2。正常场景只生成一次，故障场景第二次尝试完成，原用户消息仍只有一条。实际故障命中计数为 1，失败时背景 v1、正式方案数 0、原消息数 1，显示 service-unavailable。清理后数据库中的本次临时 trigger/function/sequence 均为 0。

- 初步提取/流水线/Mastra 回归：3 文件、48 项通过；增加两个混合 patch 用例后，提取专项 25 项通过，两次结果有重叠，不能直接相加。
- Cloud build、typecheck 通过；新增测试与 fixture 没有 E2E 类型错误，全量 E2E 类型检查仍有其他模块既有错误。
- 修改的 Cloud 文件单独执行 Oxlint correctness/no-unused-vars 与格式检查；根改动门禁不覆盖 Cloud。
- 最终改动门禁通过，37 个桌面改动文件无新增问题；`git diff --check` 通过。

已有真实聊天操作回归另行通过（1 项、1.7 分钟）：明确记住背景、候选来源查看、接受 Markdown 候选、拒绝 PDF 候选、停止后显式重试，背景版本保持正确。没有发生额外模型失败重试。证据目录为 `.audit/project-assistant-client-private/runs/77cc7765daf141a0babd6900a15a87fa/`，保存日志和最终截图。这是本轮一次回归，不替代 A04 所有语义场景的重复验收。

客户端启动器 `--check` 确认业务 API 与账号服务可达；独立实例 API、数据库、网关、Realtime、MemoryCore 均 healthy，Ark 桥接运行正常。已查看实际保存失败截图，失败界面保留原消息与重试入口，没有保存回执。

开发实例更新前确认没有活动尝试，备份并替换 `backend-discussion/dist/project-context/context-extraction.js`。基础包哈希及上一轮方案版本保护保留，新增覆盖哈希为 `7acdd32d8b76372044b1bc16744fc792ca059dcda93a2484757706b1062346c4`；备份为 `context-extraction-before-scoped-intent.js`。私有 `discussion/active-deployment.json` 记录两个覆盖，后续构建应使用当前源码，不能只重用旧基础包。

没有新增客户端协议字段、数据库产品表或生产故障注入入口。复验说明见[客户端操作说明](../../infra/project-assistant/client-validation.md)。

本记录补充 A07/A08 的实际客户端路径，不代表所有自然语言表达、模型故障、最终方案保存故障或 A16 用户真实项目审阅均已完成。模型对未知功能和建议的表述仍需人工审阅，合成方案不能替代真实项目验收。

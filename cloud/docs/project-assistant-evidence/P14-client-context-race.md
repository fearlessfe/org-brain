# P14：生成期间修改背景

日期：2026-11-13（Asia/Shanghai）。同一台电脑上两个使用隔离 profile 的隐藏 Electron 客户端，通过 Playwright CDP 操作同一独立开发实例，使用真实 Auth、PostgreSQL、Realtime 和模型。所有启动保持 `ORCA_BACKGROUND_LAUNCH=1`。

## 首次三轮揭示的问题

`project-assistant-real-context-race.spec.ts` 从客户端创建项目，保存“仅桌面、必须离线”的背景 v1。第一客户端开始生成方案，实际 `getTurn` 已进入 streaming，持久化快照确认为 v1 后，第二客户端把背景改成“仅在线网页、不开发桌面、不支持离线”的 v2。

首次三轮均失败：客户端显示旧桌面方案完成，没有版本冲突或重试入口。读取实际数据库也确认三个项目当前背景为 v2，正式方案却使用 v1，生成状态为 completed。项目分别为 `Desktop context race 1 f1ca1479`、`Desktop context race 2 5f046a52`、`Desktop context race 3 a9ba7928`。

失败证据保留在 `.audit/project-assistant-client-private/runs/b00b81b8948e42bf9ba5ab5a4acff157/`：每轮 trace、错误上下文、截图，运行日志及 `stale-plan-database-evidence.json`。这些项目是错误行为样本，不是可交付的正确方案。首次测试一直等待重试按钮，最终超时；后续测试同时观察完成回答与失败入口，错误完成会直接判失败。

根因在 `generation-commit.ts`：完成时的背景版本比较仅用于 `chat`。新建和修订方案只检查方案自身版本，遗漏当前项目背景版本。已有方案测试甚至要求保存过期背景方案，未能覆盖 A11 的要求。

## 修复与数据库验证

统一完成事务在调用方案保存逻辑、写入助手消息之前，对所有生成模式比较尝试使用的背景版本与当前项目版本。版本不一致返回现有 `version-conflict`；runner 将尝试记为失败，保留未完成输出和用户消息。没有新增协议字段、错误码或客户端版本要求。

方案回归覆盖新建和修订两种模式：旧依据不能产生正式版本或助手消息；修订失败时，原方案版本保持不变，最新人工背景保留。正常方案创建、修订、停止、事务失败及普通聊天的既有检查一起通过。

- 真实隔离 PostgreSQL：5 文件、25 项通过，未跳过。这两次测试集合不重叠。
- Cloud build 和 typecheck 通过。
- 修改的 Cloud 文件单独通过 Oxlint correctness/no-unused-vars 与格式检查；根 changed-code-quality 不覆盖 Cloud，不能用它替代。

## 独立开发服务更新

先确认没有 queued/extracting/streaming 尝试，再备份并替换 `backend-discussion/dist/generation/generation-commit.js`。替换前逐字节核对差异仅删除 chat 条件。后台 API 以及共享其网络命名空间的 MemoryCore/Ark 容器按顺序停止、启动，数据库、Auth、Realtime 和配置未修改。

基础包 SHA256 仍为 `13e79f594afb6f6b62752b31f1f7277c07af5d341a9ebce9ab156b23c0a711eb`，追加运行文件覆盖的 SHA256 为 `79341ba67db3b77815b2a7690ebe186578ffcdab01562897ce1aac09e566d6a4`。独立实例内备份为 `generation-commit-before-context-guard.js`。私有 `discussion/active-deployment.json` 记录该覆盖，基础包哈希不能单独代表当前运行代码；后续打包必须包含源码修复。

## 客户端复验及边界

复验目录：`.audit/project-assistant-client-private/runs/f212410591724026a85122d33881482c/`。每轮保存实际流式输入、失败状态、正式方案列表和重试后输入/正文；不在意外失败后自动重复生成。唯一一次显式重试是被测操作本身。

修复后的连续三轮全部通过（3.4 分钟）。每轮旧生成均为 failed/version-conflict，当前版本为 2，正式方案数为 0；显式重试均在同一 turn 上完成第 2 次尝试，最终只保留一条用户消息和一个正式方案。新快照背景为 v2，history 为空，实际输入不含旧代号，方案使用在线网页范围。客户端也可打开新方案的生成输入并看到 v2。

成功项目为 `Desktop context race 1 ab4f55ac`、`Desktop context race 2 2ceac487`、`Desktop context race 3 64d6aa6f`。共保存 6 张截图、9 份逐轮 JSON、`verified-rounds.json` 和运行日志。已查看实际失败展示与重试输入截图，逐份阅读三份方案正文。正文遵循新的交付范围，但第 1/3 轮出现不存在的“第八节”引用和未经确认的性能阈值；这不是 A16 的方案质量通过证据。

最终改动质量门禁通过（36 个桌面改动文件无新增问题），`git diff --check` 通过。全量 E2E typecheck 仍有其他模块既有错误；本次新增测试没有类型错误。服务更新后 API、数据库、网关、Realtime、MemoryCore 均 healthy，Ark 桥接运行正常。

本记录只补充 A05/A10/A11 中“背景变更期间的新建方案及显式重试”路径。双窗口同时修订方案仅有数据库证据；独立删除条目、提取阶段冲突、模型中途故障、完整 A19 故障矩阵和 A16 用户真实项目审阅不能据此标为完成。合成方案只用于范围遵循检查，不代表真实项目方案质量验收。

复验命令见[客户端操作说明](../../infra/project-assistant/client-validation.md)。

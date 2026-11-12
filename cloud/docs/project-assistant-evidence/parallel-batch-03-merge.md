# 第三批本地集成与组合验证

日期：2026-11-12。用户授权合入 P07/P09/P11 并做组合验证。起点为 `4398c9ee2b`；最终代码与测试基线为 `78c793b179`，后续仅整理交接文档。所有代码已落在本地 main，未 push、远程合并或部署。

## 合入与实际接线

- 初始交付：P07 `ea02a061fd`、P09 `44ee4595cc`、P11 `91dfb24e7b`，合并为 `971b90f3c9`。
- 后端组合：`ec56d33a85`，正式注册 001–006 迁移；启动只核验版本、checksum 和 runtime 权限，不自动迁移。接通项目/对话、上下文、生成、方案和通知路由，以及 generation、memory、publisher 的配置、启动、故障退出和停止清理。
- 方案接线：`060e5b96f8`，用户显式采纳方案建议时，在同一事务检查账号、项目和真实版本；修订复核历史正文、输入计数和快照指纹。`92ab378077` 修复准备或检查点失败后的终态处理，旧 claim 不能覆盖取消后的新 attempt。
- 消息分页：`aa41c3e435` / `05395e5e35`，新增可选 latest 方向，单次读取最近窗口并向更早分页；旧请求和旧 cursor 保持原行为。旧服务拒绝新字段时，界面回退旧分页并明确当前 turn 的恢复限制。
- 桌面入口：`551fd3edb4`，真实侧栏和顶层页面、中英文、无仓库入口、长对话通知合并、最新 turn 恢复、方案版本刷新和一次性修订模式。新页面仅保留于当前窗口会话，不扩展旧远端 RPC 页面枚举；磁盘页面偏好同样排除本地专属视图。
- 桌面实时配置：`5d9c262011`，主进程接收可选 `PROJECT_ASSISTANT_REALTIME_URL`，沿用客户端同源与开发 loopback 校验。
- 集成过程中发现同期工作区修复。未确认具体来源，复核后保留其内容并在 `0e1e80733c` 纳入本次提交：IPC/preload 项目订阅与终态清理、SSE 建连超时和 JSON 完整响应超时分离、聊天流完成时重查背景版本。新增网络测试注册到 Node runtime；未回滚或覆盖同期内容。

## 主工作区最终验证

macOS arm64；cloud 使用 Node 24.22.3 / pnpm 10.34.6，桌面使用仓库既有 pnpm 12.8.1 工具链。所有测试和启动进程均设置 `ORCA_BACKGROUND_LAUNCH=1`。未启动 Electron 窗口。

| 检查 | 结果 |
| --- | --- |
| 根目录 `pnpm install --frozen-lockfile --ignore-scripts` | 退出 0，刷新本地契约包，lockfile 不变 |
| 根目录 `pnpm tc` | 退出 0，node / CLI / web 类型检查通过 |
| 根目录 `pnpm test`，项目助手、导航、偏好持久化、RPC 与 runtime 边界相关范围 | 27 文件通过，294 项通过；1 文件/1 项真实 Auth 测试未启用而跳过 |
| `ORCA_CODE_QUALITY_BASE=4398c9ee2b pnpm run check:code-quality:changed` | 退出 0，63 个根工作区 JS/TS 文件，各类检查及设计系统均 0 新问题；cloud 另跑自身检查 |
| `pnpm run build:electron-vite` | 退出 0，main/preload/renderer 构建通过；构建不等于渲染验收 |
| cloud 服务 `build` / `typecheck` | 均退出 0 |
| cloud `pnpm test:project-assistant --maxWorkers=1 --no-file-parallelism` | 契约 9 项、服务 29 文件 230 项全部通过，无 skipped |
| cloud `pnpm --filter @orca-cloud/project-assistant test:postgres --maxWorkers=1 --no-file-parallelism` | 21 文件、112 项通过，无 skipped |
| `git diff --check` | 退出 0 |

生产组合用例走实际 `loadConfig → startServer → HTTP`，使用真实独立 PostgreSQL、实际 Mastra/Anthropic SDK 与 loopback provider 响应：背景保存、生成方案 v1/v2、读取不可变快照、事务通知与发布/补读；另覆盖截断不写正式版本、通知失败事务回滚、旧库拒启动及升级、缺模型不入队、运行中停止和后台故障关闭。外部模型输出是受控 fixture，不是 GLM 真实语义验收。

## 发现与修正

- 生产准备流程曾将查询附带的 position 字段直接传入严格 ConversationSchema，使任务停在 queued；已复用 PositionedConversationSchema 规范化。
- 主工作区首轮最终后端回归为 229 passed / 1 failed：停止服务后立即查 `pg_stat_activity` 偶见 1 条连接。已核对本机 pg-pool 3.14.0：`pool.end()` 可先于异步连接关闭和服务器活动行消失返回。独立 100 轮、每轮 10 连接的检查中，1 轮即时活动行非 0，下一次查询即为 0，未加入固定 sleep。
- `4b0924dad3` 将两处关闭断言改为最多 5 秒轮询连接归零，超时仍失败；连续 10 轮生命周期测试通过。主工作区随后完整重跑通过上述 230 / 112 项。
- 分支追加回归曾遇 ENOSPC，未将其计作通过。清理本轮 P09/P11 工作区可再生依赖后，实际只释放约 50 MiB，共享依赖的 du 大小不等于可回收空间。最终数据库测试改为单文件 worker，临时 PostgreSQL 设置 max_wal_size=64MB、min_wal_size=32MB、checkpoint_timeout=30s；不减少用例，不关闭 fsync，用例内部并发仍正常执行。

## 清理和验证边界

最终测试仅使用随机 loopback 端口和本任务临时 PostgreSQL cluster；所有套件仍由既有 fixture 创建独立数据库与非 owner runtime 角色。结束查询遗留套件数据库 0、runtime/migration 角色 0，随后停止 cluster 并删除其临时目录。没有连接或迁移共享数据库，没有改 MemoryCore 配置、真实凭据、共享容器或服务器。

P09/P11 独立工作区的源码、提交、证据和忽略的任务附件保留；为处理磁盘不足，已清理它们本轮安装生成的依赖/构建缓存，后续使用须按既有 frozen install 流程恢复。根工作区依赖与本轮 Electron 构建产物保留。

未完成：P08 自动提取/候选与同轮背景变更，真实 Auth/GLM/MemoryCore/Realtime 业务链、语义召回和派生删除、独立 Realtime 策略部署、P13 发布及 P14 总验收。缺少项目要求的 `$electron` 技能，隐藏 Playwright CDP、真实 Electron 多窗口、跨平台和双主题视觉验收未执行；DOM 测试和 Electron 构建不替代这些结果。

本轮本机磁盘仍接近满载，后续安装、构建或数据库测试前需检查空间；未擅自清理其他项目或全局依赖缓存。

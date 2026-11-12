# 第三批项目助手并行开发

日期：2026-11-12。用户要求根据当前进度启动多个会话并行。三个工作区均从本地 main `4398c9ee2bb6077c275d008cc5c921888f55f11d` 创建，不沿用旧 P11 分支的过时基线。

## 当前进度

P05、P06、P12 已合入本地 main，并通过组合构建、类型检查和模块测试。正式迁移注册、全局路由/配置/worker、跨模块生产事务钩子和桌面实时订阅仍待集成，不能将代码合并视为完整业务上线。详见[第二批合并记录](../../project-assistant-evidence/parallel-batch-02-merge.md)。

P04 的真实 L0 传输已验证，但 embedding 未配置，语义召回和派生记忆删除尚未验收。P07 可以实现同步、过滤、恢复与降级，真实语义链路仍受此限制。

## 三个执行会话

| 任务 | 会话 | 分支 | 独立工作目录 | 本轮交付边界 |
| --- | --- | --- | --- | --- |
| P07 记忆同步、召回过滤与恢复 | `/root/p07_memory` | `project-assistant/p07-batch03` | `/Users/pengzhen/source-code/orca-parallel/p07-batch03` | 复用 P04 adapter、P06 outbox；同步/对账、版本/来源/墓碑过滤、离线恢复及独立验证 |
| P09 方案生成与修订 | `/root/p09_plans` | `project-assistant/p09-batch03` | `/Users/pengzhen/source-code/orca-parallel/p09-batch03` | 复用 P05/P06；不可变版本、正文、快照引用、过期和冲突处理；P08 同轮变更联调后置 |
| P11 桌面界面 | `/root/p11_desktop` | `project-assistant/p11-batch03` | `/Users/pengzhen/source-code/orca-parallel/p11-batch03` | 按冻结 bridge 开发入口与各业务面板、失败/离线/冲突等状态；fixture 不计真实联调 |

三个会话已交回初始实现，随后用户授权合入并做组合验证。主会话负责公共边界、文件归属和交回审核；执行者不得再起子 agent。

## 本地合入与接线

P07 `ea02a061fd`、P09 `44ee4595cc`、P11 `91dfb24e7b` 已通过合并提交 `971b90f3c9` 进入本地 main，无内容冲突。未 push、远程合并或部署。

后续集中接线已明确分工：P07 负责正式迁移、生产后端组合与生命周期；P09 负责 P06 方案来源显式采纳、修订输入校验与生成失败终态；P11 负责真实顶层导航、兼容持久化与全局翻译；主会话接桌面 Realtime URL 并在最终组合工作区重跑验证。

P09 接线提交 `060e5b96f8` 与失败终态修复 `92ab378077`、桌面通知配置 `5d9c262011` 已合入。最终组合结果另写入证据记录；分支各自通过不代替组合验证。

后端生产组合 `ec56d33a85`、桌面全局接线 `551fd3edb4`、最新消息兼容分页与连接关闭时序修正也已合入。主工作区最终通过服务 230 项、PostgreSQL 专项 112 项、契约 9 项和桌面相关 294 项；真实 Auth 1 项未启用而跳过。完整命令、发现与未验收项见[第三批组合验证](../../project-assistant-evidence/parallel-batch-03-merge.md)。

## 文件与事务边界

- P07 独占服务 `src/project-memory/` 的新增同步/召回实现和对应测试；保留已有 adapter API 兼容。预留 `005-project-memory.sql`。
- P09 独占服务 `src/project-domain/` 下方案专属模块、`src/http/plan-routes.ts` 及对应测试。预留 `006-project-plans.sql`。
- P11 独占 renderer `components/project-assistant/`、`store/project-assistant/` 和对应测试。
- 公共 contract、ports、manifest/lockfile、服务 app/index/config、正式迁移注册表、全局测试脚本、桌面导航/preload/i18n 聚合由主会话集中处理。需要改动时先交准确文件、签名与理由，不建立第二套协议。
- P09 已确认 P05 当前只允许 chat，主会话授权其独占修改 generation 内最小必要接点：模式检查、事务内方案完成 hook、complete 分支与 runner 传递，并补跨模块行为测试。保留 chat 行为，缺少能力时明确 unsupported。P06 仍由主会话协调，不抢改。
- 跨领域写入必须复用同一事务，保持领取/取消/版本校验，不另建生成状态机。

## 隔离、验证与交回

每个会话只在自己的 worktree 读写、安装和测试，使用独立依赖及编译输出。被忽略的工作计划、MVP 方案和部署附件已复制；没有复制任何 `.env` 或凭据。先读本工作区 AGENTS.md；TS 工作读取相应技能，UI 遵守 STYLEGUIDE。

所有测试和 agent 启动进程设置 `ORCA_BACKGROUND_LAUNCH=1`。真实 PostgreSQL 仅使用随机隔离测试环境，复用已有 fixture。cloud 验证基线为 Node 24.22.3 / pnpm 10.34.6；桌面使用既有仓库工具链。真实模型/记忆缺配置明确记录未执行，不将关键词检索算语义，不将 mock 算真实业务。

Electron 验证必须使用 `$electron` 与隐藏 Playwright CDP；缺技能记录环境缺口，不能改用 computer-use 或显示窗口。各执行者不得 push、merge、部署、改共享服务器/数据库/MemoryCore 配置，也不得终止其他会话进程。

交回本任务代码提交及 `cloud/docs/project-assistant-evidence/P07.md`、`P09.md` 或 `P11.md`，列出 SHA、具体命令及结果、未执行项、所需集成接口和测试清理情况。

## 后续顺序

1. 主会话集中处理第二批尚未完成的生产接线及本批必要接口增量；共享文件和迁移注册串行修改。
2. P07 可交接后启动 P08；P09 与 P11 可继续独立开发，涉及 P08 的完整业务验收等待联调。
3. P13 现阶段仅适合准备 CI/配置/部署脚本，实际发布等待业务链路完成；本批未启动第四个执行者。
4. P14 在最终同一个集成提交上进行，不能以本批模块测试替代。

## 启动后确认的限制

- P07：当前 MemorySource 与 P06 快照校验要求来源对应正式 context entry。本批同步已确认背景（包括 message 来源），不伪造条目来注入未确认讨论；独立聊天记忆需要后续协议与 P08 联调，完整 A18 仍待验收。
- P11：现有 bridge 足够开始界面开发，独立导出可注入 bridge 的 ProjectAssistantView。执行者未找到本地 `$electron` 技能，真实隐藏 Electron 验收记录环境缺口，仍按规则完成可运行的类型与交互检查。

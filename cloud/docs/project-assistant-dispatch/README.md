# 项目助手第一批并行任务交接

日期：2026-11-12。基线：`12d7f08fc929f2e560af51d08f63a63df9c1e172`（P00 已实现并提交）。


## 执行安排

| 任务 | 分支 | 会话 | 初始安排 |
| --- | --- | --- | --- |
| P01 身份鉴权 | `project-assistant/p01` | `p01_identity` | 模块/真实 Auth 已验证；六项业务路由已集成，完整端到端待后续 |
| P02 项目与消息 | `project-assistant/p02` | `p02_domain` | 模块、独立 PostgreSQL 与后端集成已验证；归档 guard 待 P05 |
| P03 Mastra/provider | `project-assistant/p03` | `p03_model` | 本地模型适配已验证；真实模型缺独立 API key |
| P04 MemoryCore | `project-assistant/p04` | `p04_memory` | L0 适配与真实传输已验证；语义及派生删除待配置/验证 |
| P10 桌面 bridge | `project-assistant/p10` | `p10_desktop` | 客户端、真实 Auth 与全局接线已验证；OS/UI/后续业务待联调 |

任务卡见本目录 P01/P02/P03/P04/P10.md。会话并发上限为三个执行者加一个集成负责人，不能将“可并行的五项”误报为“五个同时运行的会话”。

后续依赖：P01/P02/P03 完成后才能完整验收 P05 与 P06；P01/P02 后可做 P12（客户端联调需 P10）；P10 冻结实现后可做 P11 fixture 界面。P04+P06 才做 P07；P05+P06+P07 才做 P08。P09 依赖 P05/P06，同轮背景变更还需 P08。P13 早期仅可准备 CI/部署脚本；实际发布等业务链路完成，P14 在同一集成提交上验收。

## 所有会话必读

在分配的 worktree 中阅读 `AGENTS.md`、`cloud/docs/project-assistant-work-plan.md`、`docs/project-brain-mvp-implementation-plan.md`、`cloud/apps/project-assistant/README.md`、`cloud/docs/project-assistant-evidence/P00.md`、`cloud/infra/project-assistant/DEPLOYMENT.md` 及基础设施 README。这些被忽略的交接资料已复制到每个 worktree，不能假设它们属于 Git 基线。

采用独立自部署 Supabase Auth + PostgreSQL + Hono + Mastra + 已授权的 MemoryCore。项目无需 Git、目录或 SSH 执行主机；不使用 Orca Cloud 账号或 CLI 凭据。产品只开放单人，成员/作者底座必须保留。上下文事实以业务 PostgreSQL 为准，记忆为可重建派生数据。P00 只交付骨架和契约，没有业务路由、鉴权、SQL、模型、记忆或桌面桥接。

公共类型仅来自 `@orca-cloud/project-assistant-contract`，内部接口见 `cloud/apps/project-assistant/src/ports/`。先查复用，再实现。读取或修改 TypeScript 前使用 `typescript-best-practices` 及其要求的类型纪律技能。存在 `.codegraph/` 才使用 CodeGraph。

## 隔离及所有权

只读写分配给自己的 worktree，所有 shell 调用显式指定该目录。不得修改主工作区或另一个任务的文件。每个任务独立分支、独立依赖安装，不链接主目录的 node_modules 或共享构建输出。

集成负责人独占：所有 manifest/lockfile、contract、ports、app.ts/index.ts/config.ts 等服务全局注册、迁移注册表、测试脚本注册、preload 全局注册、导航、全局 i18n、CI。如需改动，先发消息说明准确文件、字段/依赖版本及原因；负责人集中生成补丁后再通知接入。可编写本任务的 factory、模块和 isolated harness，不复制公共类型或制作假实现以绕过依赖。SQL 草稿放 `src/postgres/drafts/p02-*.sql`，迁移注册由集成者完成。

不能自行部署、重启共享容器、修改实例配置、升级镜像、迁移共享数据库、清空用户/记忆/数据卷、推送或合并。允许隔离的本地测试。已有服务的只读能力探测和独立测试范围的调用按任务卡执行；测试对象使用任务 ID + 随机 run ID，只清理自己的对象。P02 若需远端独立数据库，先向集成负责人提交操作计划统一安排。凭据不得输出到工具日志、代码、报告或普通文件；使用服务器受控文件/测试环境。缺真实凭据明确报告未执行。

## 验证及交付

测试和服务启动始终设置 `ORCA_BACKGROUND_LAUNCH=1`。cloud 使用 pnpm 10.34.6 / Node 24 支持基线；桌面使用 pnpm 12.8.1；不要更新无关依赖。跑受影响的 build/typecheck/test，使用行为用例。真实测试入口缺配置必须返回 not-executed/非零，不算成功。共享服务器只由集成负责人变更。

提交本任务代码与 `cloud/docs/project-assistant-evidence/Pxx.md`（仅 stage 本任务文件，勿提交被忽略的附件）。报告实现范围、commit SHA、具体检查命令及退出码、A 编号、未执行项、剩余依赖与清理结果。不擅自扩大到下一阶段任务。结束向集成负责人报告；不要自行 push/merge。UI 工作遵守 STYLEGUIDE，真实 Electron 只能隐藏 CDP 检查；缺 `$electron` 技能时记录，不用 computer-use。

最终汇总与未验收项见 [第一批交付记录](../project-assistant-evidence/parallel-batch-01.md)。所有会话已交回，未自动扩展执行下一批。

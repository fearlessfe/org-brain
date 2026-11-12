# 第二批项目助手并行开发

日期：2026-11-12。业务代码基线：`ab0689fde6`，包含第一批桌面全局接线与 GLM-5.3 真实模型验收。用户已要求创建新会话并行开发。本批只做下列明确任务，不自动扩展 P07/P08/P09/P13/P14。

| 任务 | 分支 | 独立工作目录 | 安排 |
| --- | --- | --- | --- |
| P05 持久化生成 | project-assistant/p05 | /Users/pengzhen/source-code/orca-parallel/p05 | 首批三个执行槽之一 |
| P06 上下文与快照 | project-assistant/p06 | /Users/pengzhen/source-code/orca-parallel/p06 | 首批三个执行槽之一 |
| P12 私有通知 | project-assistant/p12 | /Users/pengzhen/source-code/orca-parallel/p12 | 首批三个执行槽之一 |
| P11 桌面界面 | project-assistant/p11 | /Users/pengzhen/source-code/orca-parallel/p11 | 可按冻结 bridge 开发；等待执行槽，不算已启动 |

本会话负责分派和后续集成；同时最多三个执行者。各任务必须在自己的工作目录执行所有读写、安装、构建和测试，不能使用另一个 worktree 的 node_modules 或编译输出，也不能修改主工作区。没有 .codegraph 时跳过 CodeGraph。只提交本任务文件，不 push/merge，不部署或更改共享服务器。

## 必读

- 根目录 AGENTS.md 与适用子目录规则。
- cloud/docs/project-assistant-work-plan.md 中对应任务和验收矩阵。
- docs/project-brain-mvp-implementation-plan.md。
- cloud/apps/project-assistant/README.md。
- cloud/docs/project-assistant-evidence/parallel-batch-01.md、integration-backend.md、P03-bigmodel.md、P10.md。
- cloud/infra/project-assistant/README.md、DEPLOYMENT.md。
- 本目录对应任务卡。

被 Git 忽略的方案和部署附件由集成负责人复制到各 worktree；不要假设它们随提交出现。读取/编辑 TS 前使用 typescript-best-practices 及其要求的类型纪律技能。先查复用，再实现。

## 公共边界与文件所有权

公共协议唯一来源为 @orca-cloud/project-assistant-contract，内部四个端口位于服务 src/ports。contract、ports、manifest/lockfile、服务 app/server/index/config 全局注册、迁移注册表、全局测试脚本、导航和 i18n 聚合由集成负责人独占。需要变动时先提交准确文件、签名和原因；不要复制协议或用成功空实现绕开依赖。各任务可以提交自己的模块、factory、独立 harness 和 SQL 文件；在自己的测试中显式应用专属 SQL，正式迁移注册后续集中完成。

迁移序号预留：P05=002-generation.sql；P06=003-project-context.sql；P12=004-project-notifications.sql。禁止修改已发布 001 SQL 或其 checksum。如果跨任务外键需要后置迁移，报告依赖，不创造互相循环依赖。

并行事务约束：P05 只负责 generation/attempt/event 的权威状态和提交校验；P06 只负责 context/version/snapshot 与记忆同步待办；P12 只负责通知日志及其订阅/补读。跨领域提交都必须复用同一个 PoolClient/事务，不允许授权检查完另开事务写入，也不允许先提交数据再单独写通知或记忆待办。集成点通过准确签名和事务接口交接，不能提前声明完整联调已完成。

## 验证及交回

所有测试和进程启动设置 ORCA_BACKGROUND_LAUNCH=1。cloud 使用 pnpm 10.34.6 / Node 24 基线，桌面使用 pnpm 12.8.1。独立 pnpm install --frozen-lockfile --ignore-scripts；不改 lockfile 解决无关问题。仅运行受影响检查。真实数据库使用本机独立随机 cluster/数据库/角色和端口；不得迁移共享库，不得停止其他进程。复用已有 PostgreSQL fixture，缺配置明确标未执行。

密钥不得输出、复制进任务文本或普通文件；不复制根 .env 给 worktree。真实模型配置由集成负责人后续安全注入；本轮 GLM 适配器已验证不等于本任务真实业务验收。MemoryCore embedding 未启用，P07 未开始，不伪造语义成功。

交付本任务代码提交及 cloud/docs/project-assistant-evidence/Pxx.md：写清实现范围、具体测试和退出码、A 编号、未执行项、待集成文件/调用签名、清理情况；提交后发回 SHA。不得把 fixture、跳过测试、模块测试等同于完整 MVP 验收。没有明确分派不得再启动子任务或子 agent。

## 本轮启动记录

已创建并启动三个独立执行会话：`/root/p05_generation`、`/root/p06_context`、`/root/p12_realtime`，均已读交接并进入实现。P11 分支和工作目录已准备，但尚未启动会话；没有把它算作第四个同时执行者。

分派提交 `9de1160758`；公共接口增量 `bb528f68fe` 已交三个执行者 cherry-pick。该增量把内部 complete 提交改为正文和用量，由数据库分配消息 ID/序号；新增有界 ProjectChangePageSchema。契约 8 项测试与服务 typecheck 通过。

冻结的协作接口：
- P05 已校验 claim 的事务内调用 P06 `applyContextPatch({client,identity,projectId,expectedVersion,patch})` 和 `persistContextSnapshot({client,identity,snapshot})`。
- P06 最终快照持久化重新检查当前背景版本；SQL 003 的 attempt 外键依赖 P05 SQL 002。
- P05/P06 注入 P12 `recordProjectChange({client,projectId,kind}):Promise<void>`，同事务写通知日志，后台发布；锁顺序为项目先于 turn/attempt。
- P12 补读路由 `POST /v1/project-assistant/projects/:projectId/changes`，body `{after}`，返回 ProjectChangePageSchema；所有提醒都先重新鉴权补读后再更新 renderer。
- 现有公开 Realtime 入口只转发 WebSocket。publisher 使用可信服务端 `PROJECT_ASSISTANT_REALTIME_PUBLISH_URL` 指向内网 `/api/broadcast`，不改共享 nginx。私有频道授权缓存限制单独记录，不能宣称撤权会立即断开服务端旧连接。

本记录证明任务已经启动和接口已对齐，不是第二批开发完成报告。各任务最终证据和代码待执行者交回；本轮没有部署或修改共享服务。

## 分支交回与合并

P05、P06、P12 已交付并按用户要求合入本地 main；各自实现与验证记录一起保留。合并工作区验证及未完成的全局接线见 [第二批合并记录](../../project-assistant-evidence/parallel-batch-02-merge.md)。P11 尚未启动，没有新增实现。

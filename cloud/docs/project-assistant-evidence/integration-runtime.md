# 正式后端组合验证

验证日期：2026-11-12。实现提交：`ec56d33a8522d17cb08e9f96803f5958887c813a`，基于 `05395e5e35`，包含此前 P07、P09、P11 分支集合及 P09 来源校验、准备失败终态、消息 latest 分页增量。

## 范围与生产入口

生产 `loadConfig → startServer → createProjectAssistantBackend` 接通 P02 项目/对话、P05 生成、P06 正式背景/快照、P07 已确认背景记忆、P09 方案和 P12 持久通知。测试通过实际 HTTP 路由调用，不手工替换这些领域模块。模型复用 Mastra/Anthropic adapter；MemoryCore 和发布器复用原 adapter。

- 正式迁移注册 001–006，保留既有 SQL 与 checksum。runtime 启动只读核验完整台账；旧库、错 checksum、权限不足拒绝启动，不自动迁移。runtime 角色新增台账 SELECT 要求，不授予写台账权限。
- 项目/对话/背景/生成/方案通知在原业务事务内记录；幂等回放不重复通知。P02 归档复用 P05 活动 turn guard。
- 生成准备读取真实背景、当前消息、完成历史和指定旧方案，通过 P06 预算和实际 adapter token counter 生成可读取快照，再由 P05 claim 校验后提交。
- 模型未配置：submit/retry 返回 `unsupported-capability`，不留下永远 queued 的新 turn。记忆未配置：快照为 `degraded/unsupported`。发布器未配置仍保留通知日志和鉴权补读。P08 路由明确 501，未提供自动提取或候选的伪成功。
- HTTP 监听成功后启动已配置 worker。关闭先 abort，再停 HTTP 接收，最多五秒关闭剩余 HTTP/SSE，等待后台完成后释放 pool；重复 stop 幂等。后台意外结束关闭全部 worker 与 HTTP；Node 入口将进程退出码置 1。

配置变量、非秘密示例、权限和关闭顺序见 [服务 README](../../apps/project-assistant/README.md)。服务端发布 URL 与桌面订阅 URL 独立。

## 环境与结果

仅在独立 worktree `orca-parallel/p07-batch03` 执行，独立 cloud 依赖，无共享 node_modules。macOS arm64、Node 24.22.3、pnpm 10.34.6、PostgreSQL 17.11。所有测试启动均设置 `ORCA_BACKGROUND_LAUNCH=1`。

| 检查 | 结果 |
| --- | --- |
| `pnpm --dir cloud --filter @orca-cloud/project-assistant build` | 通过，含 contract 构建及 SQL 资产复制 |
| `pnpm --dir cloud --filter @orca-cloud/project-assistant typecheck` | 通过 |
| 最终 `pnpm --dir cloud --filter @orca-cloud/project-assistant test` | 28 文件、229 项通过，0 跳过 |
| 前一轮 `pnpm --dir cloud --filter @orca-cloud/project-assistant test:postgres` | 20 文件、111 项通过，0 跳过；最终全量测试覆盖该集合及新增生命周期断言 |
| `pnpm --dir cloud --filter @orca-cloud/project-assistant-contract test` | 3 文件、9 项通过 |
| 修改 TypeScript 文件 oxfmt 0.73.0 | 通过；临时格式配置仅移除 cloud 忽略，不修改仓库格式配置 |
| `git diff --check` | 通过 |

实际命令经 `npm exec --yes --package=node@24.22.3 -- pnpm ...` 固定 Node 版本。真实 PostgreSQL 用例由环境注入仅指向本次 loopback 隔离控制库的 `PROJECT_ASSISTANT_TEST_DATABASE_URL`；每个套件创建随机数据库及 migration/runtime 角色。

新增生产组合 7 项覆盖：

1. HTTP 创建项目/对话、保存背景、记忆待办消费、新方案与指定版本修订，读取实际快照/版本，通知补读和发布，并验证未授权账号不能读取这些内容。
2. SDK 收到 length 截断后 turn 失败、不创建方案，用户消息不重复；SSE 补读不重新调用模型。
3. 注入通知写入失败，证明背景、记忆 outbox 和幂等回执全部回滚。
4. capabilities 明确报告当前配置；P08 返回 unsupported。
5. 001 旧库拒绝生产启动；显式升级完整 001–006 保留数据；重复迁移不重复应用；checksum 篡改拒绝启动；无模型 submit 不入队。
6. 故意移走 generation 表触发后台异常，验证监听关闭、失败回调触发、runtime 数据库连接归零。测试中的固定 `project_assistant_worker_failed` 日志是本项预期输出。
7. 持续模型响应期间归档返回 active-turn；停止服务中断 worker，重复停止成功，已保存背景保留且 runtime 连接归零。

组合测试曾发现并修复 strict Conversation schema 误接包含 position 的查询行导致 queued turn 不推进：改用已有 PositionedConversationSchema 在边界解析并取出正式 Conversation。旧数据库测试也已迁移到正式注册表；不存在多套手工重复迁移。消息 fixture 通过合法 turn/attempt 外键写入，不削弱生产约束。

## 限制和清理

本次模型通过真实 SDK 与 HTTP transport 调用 loopback 协议 fixture；MemoryCore 和通知发布也使用 loopback adapter fixture。它们证明生产组合和协议边界，不证明真实模型质量、真实 Auth 服务、远端 Realtime 或真实 MemoryCore 语义检索。未读取共享凭据、未部署、未修改共享服务或迁移共享库。

MemoryCore embedding 未配置，semantic 明确 unsupported，关键词不充当语义。P07 当前仅同步已确认背景及真实业务 entryId；未确认讨论、独立聊天记忆、完整 A18 仍待后续协议/P08 集成。P08 未在本轮扩展。

所有套件数据库与临时角色剩余数均为 0；本轮专属 PostgreSQL cluster 已停止并删除其临时目录及状态文件。桌面/Electron 集合验证由主会话独立执行，不计入本文件结果。

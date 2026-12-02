# 持久化生成

P05 提供 PostgreSQL turn/attempt/event 状态机、runner、队列 worker 和 HTTP/SSE factory；P09 复用该流程完成显式方案生成和修订。生产入口集中组合 P06/P07/P08/P09/P12，服务启动只核验迁移，不自动迁移或发布共享服务。模块测试与生产入口组合测试分别记录，均不替代真实外部服务验收。

## 接线

- 注册 `002-generation.sql` 为第二次正式迁移，SHA-256 为 `fa51180a18a6560adaf6c8d123ca7dcf83a2267888afeae409d28a78f5c2091c`。不得改写 001。运行角色沿用业务表的 SELECT/INSERT/UPDATE 和序列 USAGE，无需 DELETE 或 DDL。
- `createGenerationDomain({pool, hooks})` 使用最小权限 runtime pool，提供 `submitTurn/getTurn/cancelTurn/retryTurn`、`claim/renew/commit/fail/interrupt`、`readEvents/recoverExpired`。
- `createProjectDomain({pool, assertProjectCanArchive})` 的 guard 改用本目录 `turn-commands.ts` 导出的 `assertProjectCanArchive`，在 P02 已持有项目锁的事务中检查活动 turn。
- `createTurnRoutes({domain, authBoundary, verifier, pollMs?})` 注册四项 operations 和 `GET /v1/project-assistant/turns/:turnId/events`。`authBoundary` 和 `verifier` 均复用 P01。SSE 初次读取和每批补读检查成员/参与者，发送前重新验 JWT。身份失效或成员撤权关闭连接，下一次连接由正常 HTTP 返回错误。
- `createGenerationRunner({domain, model, workerId, leaseMs, prepare})` 返回 `run({identity, turnId, signal})`；它领取之后才调用 prepare/provider，并在外部计算期间续租。`prepare({claim,signal})` 必须返回真实 `Result<Snapshot>`，不能注入空背景冒充已组装快照。生产 prepare 先执行 P08 提取与提交，再用 P06 assembler 组装当前版本快照。
- `createGenerationWorker({pool,domain,run,issuer,pollMs?})` 返回后台 `run(signal)`。显式调用后才轮询；每轮先恢复过期租约，再领取有权限的 queued turn。进程停止时 abort，等待任务结束并关闭 pool；普通 Pi 群聊的租约过期后，worker 重新领取同一 attempt，并从原快照恢复。其他生成流程将过期 attempt 标为 interrupted。worker 的循环异常由服务 supervisor 记录脱敏错误并处理，不能静默放弃后台循环。

`GenerationCommitPort` 的 complete 变体已由集成负责人修改为 `{kind:'complete',text,usage,plan}`。最终消息的作者、ID、序号和时间由 P02 appendAssistantMessage 在事务内生成，调用者不能提供。chat、new-plan 和 revise-plan 复用同一个 runner。new-plan/revise-plan 需要 P09 的 validatePlanMode/completePlan 钩子；方案记录由完成事务生成，不接受调用者直接传入非 null plan。proposal 提交通过 P08 同事务保存候选，并复用 turn 事件和 effect 去重。

## 同事务钩子

`GenerationHooks` 接口位于 `generation-hooks.ts`：

- `persistSnapshot({client,claim,snapshot}): Promise<void>`：接 P06 `persistContextSnapshot({client,identity:claim.identity,snapshot})`。
- `patchContext({client,claim,kind:'context',expectedVersion,patch}): Promise<ContextVersion>`：接 P06 `applyContextPatch({client,identity:claim.identity,projectId:claim.projectId,expectedVersion,patch})`。
- `recordChange({client,projectId,kind:'turn'|'proposal'}): Promise<void>`：接 P12 `recordProjectChange`，只写本事务的持久化通知记录，不能在此调用 Realtime 外部网络。

P05 在同一 client 上先锁项目，再锁 turn/attempt，校验请求身份、项目、当前 attempt、worker、代次、取消和数据库租约。钩子不能开第二个事务；所有业务记录和通知一起提交。每次提交结束前再次检查租约，慢钩子越过期限会回滚。终态保留最后 worker/lease 字段用于审计，但不允许它续租或写入。

`generation_effects` 保存每个 turn 的 context patch 指纹及已提交结果。相同 patch 的显式重试返回原回执；同 turn 更换 patch 拒绝，避免把已保存背景再应用一次。P08 使用同一表记录候选和提取无变更的 effect；失败回答后的重试跳过已经完成的提取。008 只扩展 effect kind 约束，none 结果经过相同 claim 和租约校验，不写背景或保存成功回执。

`readCompletedTurns({client,identity,conversationId,contextVersion,beforeSequence,limit})` 只读取指定版本中已经 completed 的完整 user/assistant 回合，且提问早于本次用户原文。Pi 房间会纳入前一轮在本次提问后才送达的回复；返回按消息序号排序的 Message[]。给 P06 assembler 的回调应通过 domainTransaction 包装此函数，数据库事务结束后再调用网络计数器。

## 持久化与恢复语义

启用 Pi 的普通聊天室允许在回复期间提交下一条消息。每个提交立即记录作者和消息序号，worker 仅能领取房间内最早的活动 turn。其余模式仍要求房间空闲。停止、失败或中断后可在房间空闲时显式重试。重复 submit/stop/retry 使用 P02 的账号级操作回执；重复请求不复制用户原文，重试创建新的 attempt。归档由同一个项目锁和活动 turn 检查保护。

Pi 在房间 SQLite 中用 attempt ID 保存提交和结果。恢复时先领取 PostgreSQL 执行租约，再核对房间存储身份、成员权限和快照；已保存的结果可直接补发。模型调用中断时可能重新请求模型。若该 attempt 已产生交互请求且缺少最终回执，需显式重试。

检查点保存完整累计文本，序号在整个 turn 的所有 attempts 间单调递增。SSE 只读取已经提交的事件，支持 Last-Event-ID；订阅、断线或重连不会调用模型。未来游标、范围不符和已清理的事件区间拒绝。当前没有自动删除事件的保留任务。

仅完整 provider 结束且最终正文与检查点一致时创建助手消息；截断、错误和断流只保留已提交检查点。失败提交没有正式消息；进程在未知提交结果处退出时，由数据库状态和租约恢复判定，不能自行重发模型请求。

002 增加 messages(turn_id,conversation_id) 的真实外键。早期 P02 测试中直接 append 消息、没有 turn 的 fixture 必须改为合法生成记录；不能为了迁就旧 fixture 移除此约束。升级若存在手工写入的孤立消息，会拒绝迁移并保留原事务，不默默丢弃数据。

## 检查

所有检查设置 `ORCA_BACKGROUND_LAUNCH=1`。独立 PostgreSQL 的连接变量沿用 P02 fixture；无连接时测试明确 skip，不算验收通过。

```sh
pnpm --filter @orca-cloud/project-assistant build
pnpm --filter @orca-cloud/project-assistant typecheck
pnpm --filter @orca-cloud/project-assistant test src/generation
```

正式 `test:postgres` 入口包括 generation 数据库测试。测试数据库和角色由既有 createTestDatabase 创建并清理，测试按需要选择正式迁移范围。独立 hook fixture 只证明事务边界；生产组合测试负责验证实际 P06/P07/P08/P09/P12 接线。

## Final provider request audit

Cloud answer generation now counts the complete SDK-transformed Anthropic request immediately before each transport attempt, including secret-tool continuations. Tools and provider extensions are retained in the count request; `max_tokens` is reserved separately. Count failure, overflow, cancellation, or audit failure prevents forwarding. The transport never truncates the request.

Migration 017 adds `final_model_requests`. Apply migrations with the migration role and grant the runtime role SELECT/INSERT on this table before starting the new binary. Each attempt records the exact request body, input count, output reserve, Snapshot and claim generation. The audit transaction rechecks the active claim, current background version, persisted Snapshot, room access, withdrawn messages, checkpoint epoch and recalled source versions. Records are immutable and their visibility follows the referenced Snapshot. This adds one provider token-count request per generation attempt. These rows contain model input and need the same restricted database access as Snapshots; no public API exposes them.

Answer generation and context extraction use the official TencentDB-Agent-Memory Proxy. Its synchronous final-egress gate approves the exact provider bytes after memory injection, recounts tokens and rechecks the current claim, scope, assets and sources. Direct answer transport and legacy recall are no longer runtime choices. Migration 017 retains the original final-request audit, while 018/019 provide official receipts and automatic workspace provisioning. See [official memory](../../../../infra/project-assistant/official-memory/README.md).

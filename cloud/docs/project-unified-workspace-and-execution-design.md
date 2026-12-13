# 云端多人项目与 Orca 原生多仓执行统一方案（方案 B · 修订版 v3）

架构设计与评审稿 · 2026-12-08（已吸收两轮安全与工程评审意见）  
基线提交：`origin/main` (`976c7b74ba5`) + `upstream/main` (`ca0e83a4b95`) 合并树 (`c178a1a326a`)

> [!IMPORTANT]
> **v4 评审修订（Phase 1、Phase 2 已实现并完成代码评审，实现细节与遗留项见第 8 节）**：
> 1. **仓库 URL 信任边界**：云端 `repositoryUrl` 仅允许无 userinfo 的 `https://` 与用户名固定为 `git` 的 `ssh://`（scp 形式 `git@host:path` 不作为存储格式），拒绝内嵌凭据、query/fragment、`ext::`、`file://`；桌面端首次 clone 必须经成员确认；`cloud-managed` 仓库的 `orca.yaml` hooks / setup 默认不信任，沿用原生 trust 审批；
> 2. **`proposalHash` 绑定仓库真实身份**：哈希纳入 `canonicalCloneKey` 与 `repository_items` 版本号，claim 时重验，不一致则作废；
> 3. **写模式威胁模型**：`workspace-write` 的 Worktree 只隔离分支，不是沙箱；`local-worktree-only` 为策略声明而非强制。确认卡片必须声明“确认后即信任该 agent 在本机的权限”，并默认不注入 push 凭据；
> 4. **阶段依赖重排**：Phase 1 的 Host 仅注册/心跳；Phase 2 对成员放开能力必须由 feature flag 保护，3a 门禁上线前 legacy `@codex` 路径仅限显式指令；
> 5. **inspect→modify 为两次 dispatch**：诊断后修改是新 dispatch、新 `proposalHash`，诊断摘要作为输入，不再声称“同一会话继续”；
> 6. `usesSharedRoomContext` 由服务端依据路由实际输入判定，不读模型自报；`requester-only` 结果不得进入任何共享上下文、记忆提案或后续房间 Turn；
> 7. 混合期旧节点改 URL 会被对账为删+增（`repositoryId` 变化），AC-1 已相应收窄；SQL 与 TS 的 `canonicalCloneKey` 须共享测试向量；
> 8. UI 区分“已撤销（云端）”与“已确认停止（本地 ack）”；补充限流、结果保留与审计、仓库物化流程、同账号多主机、回滚灰度等缺失项（见 4.5）。

> [!NOTE]
> **v3 修订说明**：在 v2 架构基础上，重点关闭最后 3 个安全/升级阻断项与 5 项工程落地细节：
> 1. **取消多人房间内依赖模型风险评级的免确认写入**：多人房间中所有模型生成的 `modify` 提议必须经发起人独立确认；强制校验 `proposal.hostId === grant.hostId`；`proposalHash` 完全由服务端基于完整 Proposal 重新计算，不信任模型自报摘要与风险评级；
> 2. **补齐 `inspect` 机密性边界（防信息泄露到共享房间）**：自动探查的路由模型仅接收发起人当前消息 + 结构化仓库目录（需引用他人上下文时必须先确认任务简报）；`inspect` 默认在基于 `HEAD` 的干净临时 Worktree 执行，且结果默认 **`requester-only`（仅发起人可见）**，分享到房间需发起人主动操作；
> 3. **修补滚动升级期间旧云端节点写库漂移**：Expand 迁移在数据库层安装防递归对账触发器，确保旧云端节点执行 `UPDATE projects SET repositories = $5::text[]` 时仍自动同步 `repository_items`；`canonicalCloneKey` 由服务端重算并强制项目内唯一；
> 4. **工程落地修正**：
>    - 不复用 Bot Item 专用的 `WorkerStartParams.origin`（`checkedWorkerOrigin` 仅允许 `bot-item:<uid>`），改为新增独立 `externalDispatchKey` 并在 Orchestration DB 建唯一索引；
>    - `confirm` / `cancel` / `share` / `retry` 复用现有 `withOperationReceipt`（`operation_receipts`），重试拆出 `local_dispatch_attempts` 表；
>    - `inspect` 绝不自动回滚/清理用户主工作区（优先干净临时 Worktree；主目录模式仅做前后差异告警）；
>    - 撤销范围扩展到“私有房间访问被移除”与“项目归档”，且每次 `poll`/`report` 持续重验；
>    - 租约丢失进入 `recovery-pending` / `outcome-unknown` 由原主机对账，严禁自动跨主机重分配；
>    - 统一 Phase 2 与 Phase 3a 协议边界，统一默认交付为“仅保留本地 Worktree 未提交改动（不自动 commit / push / PR）”。

---

## 1. 背景与核心目标

当前仓库同时存在两套“Project”概念，职责互补但体验割裂：

1. **云端工作空间 Project（`cloud/apps/project-assistant` + `src/renderer/src/components/project-assistant` + `mobile/src/workspaces`）**
   - 优势：面向**项目上下文与多人协作**。支持云端持久化多房间对话（Rooms）、项目级记忆与上下文快照（Context Snapshots）、方案版本评审与任务贡献复盘。
   - 短板：对代码仓库只保存裸 URL 列表，桌面端用 `localStorage` 维护目录映射；在对话中调用本地 Agent 必须手敲 `@codex` 指令、手动在每个目录起 `orca project worker`，且全链路写死了“仅项目 Owner 可执行”。
2. **Orca 原生 Project（`upstream/main` `#58069` Multi-Repo Projects + Worktrees + Orchestration）**
   - 优势：面向**本地/远端目录与代码执行**。支持一个 Project 绑定多个本地 Git 仓库或普通目录（`Project.members[]` + `ProjectHostSetup`）、一键创建独立 Git Worktree 或多仓 Task Folder、通过 `orchestration.workerStart` 驱动 Codex / Claude / Kimi 等本地 Agent，并自带统一的多仓 Source Control 与终端/会话面板。
   - 短板：以单机选目录/建 Worktree 为起点，缺少多人共享房间对话、团队级上下文沉淀以及“每个人从手机用自然语言对话驱动自己绑定的电脑改代码”的协作层。

### 1.1 目标产品体验

用**云端多人 Project 覆盖并统一任务发起层**，将**仓库定位、Worktree 创建与代码修改执行完全复用到 Orca 原生 Project 运行时**：

- **多人房间与团队上下文**：项目支持邀请团队成员加入房间共同讨论，持续沉淀团队共享上下文、架构约束与仓库职责目录。
- **自然语言对话驱动仓库路由**：成员在桌面端或手机端直接通过对话交流（例如：*“目前移动端有哪些 bug？帮我定位并修改”*），云端助手结合结构化仓库目录自动识别目标代码仓库，无需手工先切目录或手敲底层 CLI 语法。
- **按成员账号路由到个人绑定的本地 Agent（可控授权、机密隔离、不阻塞多人聊天）**：房间中的**每一位活跃成员**（不仅限于项目创建者）都可以在手机或桌面上调用**自己账号绑定的本地 Orca Desktop**（以及 Phase 3b 升级后的远端 SSH Headless Host）执行全异步代码探查与修改；多人房间内的模型修改提议必须经过发起人独立认证确认，只读探查结果默认仅发起人可见；本地直接复用 Orca 原生 `Multi-Repo Project`、`Worktree` 与 `orchestration.workerStart` 完成分支隔离、代码修改与验证。

### 1.2 为什么选择方案 B（而非单机 Bot Home 方案 A）

| 维度 | 方案 A：以单机 Orca Bot Home 为中心 | 方案 B（选定）：云端多人 Room 为中心 + 个人绑定 Orca Runtime 执行 |
| --- | --- | --- |
| 多人进房讨论与邀请 | 受限于主机在线状态与单机 Peer Share，主机休眠则房间不可用 | 云端 Room 常驻在线，天然支持邀请成员、权限分级与多端历史同步 |
| 团队上下文治理 | 上下文散落在单机 `~/.orca/bots/<id>` 文件目录中 | 云端统一管理结构化上下文快照、候选提案确认与跨房间检索 |
| 成员手机调用各自电脑 | 所有对话跑在 Bot 宿主机一台电脑上，无法各自调自己的本地环境 | 每个成员的请求严格路由到**本人账号绑定的本地 Orca Desktop / 远端主机** |
| 原生 Orca 能力复用 | 原生复用 `Project` / `Worktree` / `orchestration` | **同样 100% 复用**原生 `Multi-Repo Project`、`Worktree` 与 `orchestration.workerStart` |

---

## 2. 最新代码基线与现状差距审计

基于已合并的 `origin/main` (`976c7b74ba5`) 与 `upstream/main` (`ca0e83a4b95`)，代码库已具备以下关键积木，但也暴露出 **6 个必须解决的结构性阻塞点**。

### 2.1 可直接复用的现有能力

- **云端成员与房间可见性底座**：`project_assistant.project_members`、`project_assistant.private_room_access` 与 `project_assistant.visible_room_members`（`cloud/apps/project-assistant/src/postgres/sql/026-contribution-review.sql`、`cloud/apps/project-assistant/src/project-domain/project-access.ts`）已支持多成员读写真实署名的房间消息及私有房间访问控制。
- **云端操作幂等底座**：`withOperationReceipt` / `project_assistant.operation_receipts`（`cloud/apps/project-assistant/src/project-domain/operation-receipts.ts`）已提供基于 `(subject, request_id)` 与 payload 指纹的事务级幂等回放。
- **手机到指定配对电脑的设备级通道**：`origin/main` (`976c7b74ba5`) 新增了 `/workspaces/[hostId]` 路由、`mobile/src/workspaces/use-device-execution-hosts.ts` 及桌面端 E2EE RPC `pairing.projectWorkerIds`（`src/main/runtime/rpc/methods/pairing/pairing.ts`）。
- **上游原生多仓 Project 模型（`#58069`）**：`src/shared/project/project-types.ts` 与 `src/shared/project/project-config-types.ts` 已支持 `Project.members[]`（0..N 个 Git 仓或普通文件夹）与 `ProjectHostSetup`。
- **上游 Bot 绑定 Project 的运行时上下文（`#59030`）**：`src/main/bots/bot-project-session-context.ts` 与 `src/main/bots/bot-project-runtime-env.ts` 已实现从绑定的 `Project` 收集本地 `Repo`、校验路径包含关系并向 Agent 会话注入仓库目录与环境变量。
- **原生 Orchestration 生命周期与停止机制**：`src/main/runtime/rpc/methods/orchestration/worker/start/local-worker-start.ts`、`src/main/runtime/rpc/methods/orchestration/worker/worker-stop.ts`（`orchestration.workerStop` / `stopWorkerAndHelpers`）及 `src/main/runtime/orchestration/db/worker-dispatch/worker-dispatch-state.ts`（`WorkerDispatchState`）提供了 worker 启动就绪、状态持久化与级联停止能力。

### 2.2 六大阻塞点（代码级定位）

#### 阻塞点 1：全链路 6 处写死 `Owner-Only`，受邀成员被完全拦截且缺少 `subject` 查询隔离

1. **移动端拦截**：`mobile/src/workspaces/use-room-cli-intent.ts`（第 48、94-99 行）在 `!owner` 时直接禁用主机查询并报错 `Only the workspace owner can run a local agent in a conversation.`。
2. **桌面端拦截**：`src/renderer/src/components/project-assistant/AssistantComposer.tsx`（第 83 行）要求 `state.selectedProject?.owner === state.session.value.subject`。
3. **云端 Turn 提交拦截**：`cloud/apps/project-assistant/src/generation/turn-commands.ts`（第 76 行）在 `project.owner !== identity.subject` 时直接 `fail('not-found')`。
4. **云端主机注册与列表缺陷**：`cloud/apps/project-assistant/src/project-domain/project-execution.ts`（第 28-75 行）限制仅 `owner` 可 `pairExecutionHost` / `revokeExecutionHost`；同时 **`listExecutionHosts` 只按 `project_id` 查询而未过滤 `subject = identity.subject`**。
5. **云端主机轮询与阶段执行拦截**：`cloud/apps/project-assistant/src/project-domain/execution-host-protocol.ts`（第 96-97 行）与 `cloud/apps/project-assistant/src/project-domain/room-cli-runs.ts`（第 24 行 `JOIN projects p ON ... p.owner_subject = t.requested_by`）均强校验项目 Owner。
6. **PostgreSQL 触发器硬拦截**：`cloud/apps/project-assistant/src/postgres/sql/037-room-cli-stages.sql`（第 11-21 行 `check_room_cli_attempt()`）在 `p.owner_subject <> t.requested_by` 时直接抛出异常。

#### 阻塞点 2：按目录手动跑 `orca project worker` 导致多 `workerId` 碎片化，且存在双账号错位与远端协议割裂

- `src/cli/project-worker.ts`（第 71-198 行）按单 `cwd` 轮询旧 job 并调用 `startWorkerRun`，与新异步多仓派发协议不兼容。
- `pairing.projectWorkerIds` 未校验桌面端当前登录的 `subject` 与手机端一致。

#### 阻塞点 3：同步占用房间 Turn 导致多人聊天队头阻塞（Head-of-Line Blocking）与租约超时

- `assertConversationIdle`（`cloud/apps/project-assistant/src/generation/turn-commands.ts` 第 34-48 行）与 `room-cli-runs.ts`（第 187 行起）将本地执行绑在 active Turn 内，任何同步等待（包括只读探查）都会卡住同房间其他成员发言。

#### 阻塞点 4：云端 `repositories text[]` + 严格契约限制在线升级，桌面端仍用 `localStorage`

- 当前数据库列为 `projects.repositories text[]`（`035-workspace-repositories.sql:1`），更新 SQL 显式写 `$5::text[]`（`projects.ts:154`），`ProjectSchema` 为 `.strict()`（`project.ts:13-34`）。混合新旧云端节点滚动升级时，仅在应用层双写无法覆盖命中旧云端节点的写入。
- 桌面端 `WorkspaceRepositories.tsx`（第 76-80 行）把路径映射保存在 `localStorage`，未接入原生 `Project`。

#### 阻塞点 5：多人房间 Prompt Injection 的完整威胁面（写篡改 + 只读数据外泄）与运行时只读边界缺失

- **写篡改面**：仅靠 `h.subject = turn.requested_by` 或依赖模型自报 `risk: 'low'` 无法阻止成员 A 的恶意消息诱导模型在成员 B 发言时篡改修改范围或改写代码。
- **读外泄面**：如果未确认的只读 `inspect` 自动读取了受 A 诱导的目标文件并把摘要直接回写到共享房间，成员 A 仍可借 B 的电脑窃取 B 本机未提交代码或敏感文件。
- **运行时边界缺失**：`orchestration.workerStart`（`src/shared/rpc-contract/orchestration/orchestration-worker-start-params.ts:18`）缺少显式只读执行策略；此外其 `origin` 字段由 `checkedWorkerOrigin`（`src/main/runtime/rpc/methods/bots-items-worker-origin.ts:13-27`、`worker-start-method.ts:86-89`）强限制为 `bot-item:<uid>` 且要求启用 Bots，不可复用为云端派发标识。

#### 阻塞点 6：缺少运行中撤销（含私有房间移出/项目归档）、幂等恢复与原生任务终态监听

- `orchestration.workerStart`（`local-worker-start.ts:284-299`）返回点是 worker 就绪（`ready`），不是任务完成；成员被移出项目、被移出私有房间或项目归档时，现有机制不会停止已运行的本地 Agent。

---

## 3. 总体架构设计

```mermaid
sequenceDiagram
    participant Phone as 成员 B 手机 / 桌面对话页
    participant DesktopRPC as 成员 B Orca Desktop (内置 Host + 原生 Runtime)
    participant Cloud as 云端 Project Assistant 服务
    participant Room as 多人共享房间 (成员 A / B / C)

    Note over Phone,DesktopRPC: 1. 账号与设备自检（E2EE 配对通道 / 本地 IPC）
    Phone->>DesktopRPC: pairing.workspaceExecutionHost({ apiOrigin, projectId, expectedSubject })
    DesktopRPC-->>Phone: { status: "ready", subject, hostId, capabilities, boundRepositoryIds }

    Note over Phone,Cloud: 2. 自然语言对话提交（携带成员 B 的 localExecutionGrant，默认 inspect-only）
    Phone->>Cloud: submitTurn("目前移动端有哪些 bug，帮我定位并修改", localExecutionGrant={ hostId, mode: "propose-modify" })
    Cloud->>Room: 写入成员 B 发言
    Cloud->>Cloud: 路由隔离（仅 B 消息 + 仓库目录生成 Proposal；若需他人上下文则标为需确认）
    Cloud->>Cloud: 服务端强制校验 hostId === grant.hostId、repositoryId 归属，并由服务端计算完整 proposalHash
    Cloud->>Cloud: 落盘 local_agent_dispatches（多人房间内所有 modify 与依赖他人上下文的 inspect 一律 awaiting-confirmation）
    Cloud->>Room: 立即输出助手回复 + 派发/确认卡片，立刻结束本次 Turn（释放房间聊天锁）

    Note over Room,Cloud: 房间内成员 A、C 全程可随时发言，inspect 与 modify 均不阻塞房间

    opt 处于 awaiting-confirmation（防止写篡改或跨成员上下文诱导读外泄）
        Phone->>Cloud: confirmLocalDispatch(dispatchId, expectedProposalHash, requestId) [成员 B 独立认证操作]
        Cloud->>Cloud: withOperationReceipt 幂等 + 校验 requester 与 proposalHash -> 状态转为 queued
    end

    Note over DesktopRPC,Cloud: 3. 成员 B 的本地执行器异步接单（同主机 Claim Lease + Fencing Epoch）
    DesktopRPC->>Cloud: pollDispatches(hostToken) [云端实时重验项目活跃 + visible_room_members + 未吊销]
    Cloud-->>DesktopRPC: 返回 DispatchAttempt (dispatchId, attemptId, claimEpoch, action, repositoryId, policy, contextToken)
    DesktopRPC->>DesktopRPC: 本地状态机 received -> materializing -> worker-starting -> running
    DesktopRPC->>DesktopRPC: inspect 使用 HEAD 干净临时 Worktree + 强只读策略；modify 使用独立 Worktree（externalDispatchKey 唯一索引防重）
    DesktopRPC->>Cloud: 上报进度 running / awaiting-approval / awaiting-input (携带 claimEpoch)

    DesktopRPC->>Cloud: 监听原生 orchestration 终态 (worker_done / succeeded / failed / stopped) -> 上报结算摘要
    alt action === 'inspect'（默认 resultVisibility = requester-only）
        Cloud-->>Phone: 仅对成员 B 展示探查摘要（绝不自动发往共享房间）
        opt 成员 B 审阅后主动分享
            Phone->>Cloud: shareLocalDispatchResult(dispatchId, expectedResultDigest, requestId)
            Cloud->>Room: 将经 B 确认的摘要发布到房间
        end
    else action === 'modify'
        Cloud->>Room: 更新派发卡片状态并推送脱敏完成回执（默认仅保留本地 Worktree 未提交改动）
    end
```

> [!WARNING]
> **补充约束（v4）**：`usesSharedRoomContext` 由服务端依据路由调用实际输入的消息来源判定；`requester-only` 的 `inspect` 结果在 `share` 之前不得进入 Context Snapshot、记忆提案或其他 Turn 的模型输入。

### 分层职责边界

| 层级 | 核心职责 | 不负责什么 |
| --- | --- | --- |
| **云端 `project-assistant`** | 多人房间消息、成员邀请与权限、项目上下文快照、结构化仓库目录（稳定 `repositoryId` + 服务端重算 `canonicalCloneKey`）、`ExecutionProposal` 服务端校验与 `proposalHash` 计算、独立确认门禁、全异步派发状态机（含幂等回执、同主机 Lease/Fencing）与全场景撤销协调 | 不保存成员本地磁盘绝对路径，不持有成员本地 Git/Agent 私钥，不让任何本地任务占用房间聊天锁，**不依赖模型自报风险评级放行多人房间写入** |
| **共享派发运行时 (`src/shared/project-assistant-host/`)** | Desktop 主进程与 Headless CLI 共用的派发协议客户端（poll/claim/heartbeat/report/abort）、本地持久化状态机与崩溃对账、确定性分支/Worktree 命名、只读/写策略封装与撤销停机协议 | 不耦合 Electron GUI 生命周期，避免桌面端与远端 SSH 主机协议分叉 |
| **桌面端内置 Host (`src/main/project-assistant`)** | 随桌面工作空间登录态自动注册/保活本机 Execution Host、以隔离策略同步云端仓库到独立 `cloud-linked` 原生 `Project`、接单后调度原生 Worktree、`orchestration.workerStart`（传 `externalDispatchKey` + `executionPolicy`）与 `orchestration.workerStop` | 不静默接管用户已有本地 `Project` 的配置/密钥/hooks，不要求桌面用户手开终端跑 `orca project worker` |
| **Orca 原生 Runtime (`Project` / `Worktree` / `Orchestration`)** | 本地仓库克隆与目录管理、Git Worktree 创建、强约束只读模式与写模式会话生命周期、`externalDispatchKey` 唯一防重索引、`worker_done`/终态事件与 `orchestration.workerStop` 级联停机、Source Control Diff 与用户手动提交/Push/PR | 不感知云端多人房间权限模型，仅按显式执行策略与短期只读上下文运行 |
| **移动端 (`mobile/src/workspaces`)** | 进入所选配对电脑的工作空间、校验手机与电脑账号一致性、控制本机执行开关（默认只读）、在卡片上独立认证确认/取消/审阅并主动分享只读结果、查看异步进度并一键跳转原生 Worktree 会话 | 不直接拼装底层 CLI 参数，不跨账号访问其他成员的执行主机 |

---

## 4. 核心模块详细设计

### 4.1 结构化仓库目录（在线迁移）与隔离式原生 `Multi-Repo Project` 桥接

#### 1. 混合新旧云端节点安全的在线迁移（Expand-and-Contract + 数据库对账触发器）

现有实现为 PostgreSQL `projects.repositories text[]`（`035-workspace-repositories.sql:1`）、`updateProject` 显式写 `$5::text[]`（`projects.ts:154`）且客户端 `ProjectSchema` 为 `.strict()`（`project.ts:13-34`）。在滚动升级期间，旧客户端可能命中**旧云端节点**并只执行 `UPDATE projects SET repositories = $5::text[]`，仅在应用层双写会导致 `repository_items` 过期。

因此采用**数据库触发器兜底的五步在线迁移**：

1. **Expand 迁移：新增 `repository_items JSONB` + 稳定 `repositoryId` + 服务端规范化函数**：
   - 新增列 `projects.repository_items JSONB NOT NULL DEFAULT '[]'::jsonb`。
   - 结构定义：
     ```ts
     export const WorkspaceRepositoryItemSchema = z
       .object({
         repositoryId: z.string().uuid(), // 稳定身份标识，修改 URL 时保持不变
         repositoryUrl: GitRepositorySchema.shape.repositoryUrl,
         /** 始终由服务端从 repositoryUrl 重算，忽略/拒绝客户端提交值，且项目内强制唯一 */
         canonicalCloneKey: z.string().min(1).max(8192),
         name: z.string().trim().min(1).max(120),
         description: z.string().trim().max(1000).default(''),
         defaultBranch: z.string().trim().min(1).max(200).optional(),
         roleHint: z
           .enum(['frontend', 'backend', 'mobile', 'infra', 'docs', 'monorepo', 'other'])
           .optional()
       })
       .strict()
     ```
   - 迁移回填现有 `projects.repositories text[]` 到 `repository_items`（每条 URL 生成稳定 UUID `repositoryId`、派生默认 `name` 与 `canonicalCloneKey`），同时**保留 `projects.repositories text[]` 列不变**。
2. **安装数据库层防递归双写触发器（覆盖命中旧云端节点的写入）**：
   - 在 Expand 迁移中同步安装 `BEFORE INSERT OR UPDATE OF repositories, repository_items ON project_assistant.projects` 触发器：
     - **分支 A（旧云端节点或旧写路径仅修改 `repositories text[]`，`NEW.repository_items IS NOT DISTINCT FROM OLD.repository_items`）**：触发器按 `canonicalCloneKey`（与 TS 侧 `canonicalCloneKey` 等价的 SQL 规范化函数）将 `NEW.repositories` 对账到 `NEW.repository_items`——**保留未删仓库的 `repositoryId`、`name`、`description`、`defaultBranch`、`roleHint`**，仅对新增 URL 分配新 `gen_random_uuid()`，仅删除被移除 URL；
     - **分支 B（新云端节点写 `repository_items`，设置事务内哨兵 `SET LOCAL app.repo_items_sync = '1'`）**：新版服务端先从每个 `repositoryUrl` **在服务端重算 `canonicalCloneKey`** 并校验项目内唯一（拒绝重复 key，不信任客户端传入值），同时投影 `repositoryUrl[]` 写入 `NEW.repositories`；触发器检测到哨兵或两列已对齐后直接放行，杜绝递归。
   - **一致性保障**：混合新旧云端节点与新旧客户端同时读写期间，无论请求落到旧节点还是新节点，`repositories` 与 `repository_items` 均实时保持强一致且元数据不丢失。
3. **能力协商 / 版本化 API（不破坏旧客户端 `.strict()` 解析）**：
   - 沿用 `cloud/packages/project-assistant-contract/src/operations.ts` 中 `listProjects` 的显式 opt-in 能力协商模式：新增专用接口 `listProjectRepositories(projectId)` / `updateProjectRepositoryItems(...)`（或独立 V2 响应 schema，仅在请求显式声明 `includeRepositoryItems: true` 时返回）。**对未声明该能力的旧客户端，继续原样返回符合旧 `ProjectSchema.strict()` 的响应体**。
4. **注入模型上下文快照**：
   - 在 `cloud/apps/project-assistant/src/project-context/` 生成 Turn 快照时，将 `repository_items` 的 `repositoryId`、`name`、`description`、`roleHint`、`defaultBranch` 注入系统上下文；模型工具参数一律只接受 `repositoryId`，不接受任意 URL。
5. **Contract 下线旧字段**：待全部云端节点、桌面与移动客户端完成升级后，移除旧 `projects.repositories text[]` 与兼容触发器。

#### 2. 桌面端本地原生 `Project` 桥接：隔离信任边界与冲突策略

废弃 `WorkspaceRepositories.tsx` 中的 `localStorage` 目录映射，在桌面主进程新增 **`WorkspaceLocalProjectSync`** 服务：

- **默认新建独立 `cloud-linked` Project，复用底层 `Repo`**：
  - 首次同步云端项目时，默认创建一个**独立的 `isStandalone: true` 原生 `Project`**，在主进程持久化绑定表记录：
    - 项目级映射：`(apiOrigin, subject, cloudProjectId) -> { localProjectId, linkMode: 'cloud-managed' | 'user-linked', customLocalName: boolean }`
    - 仓库级映射：`(apiOrigin, subject, cloudProjectId, cloudRepositoryId) -> { localMemberId, localRepoId?, origin: 'cloud-managed' }`
  - 遍历云端 `repository_items` 时，按 `canonicalCloneKey` 复用本地已有的底层 `Repo`（避免重复 clone），但**绝不静默绑定用户已手动创建的其他本地 `Project`**，避免意外扩大本地信任边界（继承其他项目的环境变量、secret grants、`ProjectConfig.mcpServers`、`orca.yaml` hooks 或额外目录）。
- **关联已有本地 Project 必须用户显式选择与确认**：
  - UI 提供“改为关联已有本地 Project”选项，弹窗展示该已有 Project 的额外成员、环境变量/secret 声明、MCP 配置与 hooks，经用户显式确认后才将 `linkMode` 置为 `user-linked`。
- **`cloud-managed` 与 `local-only` 成员分离**：
  - 本地成员严格区分 `origin: 'cloud-managed'`（绑定稳定 `cloudRepositoryId`）与 `origin: 'local-only'`（用户本地额外挂载的普通目录 `kind: 'folder'` 或辅助仓）。云端同步**永不覆盖或删除 `local-only` 成员**。
- **非破坏性删除与冲突策略**：
  - **云端删除仓库**：仅解除该 `cloudRepositoryId` 的托管关系，**绝不删除本地 `Repo`、Git Worktree 或未提交修改**。
  - **项目重命名**：云端重命名同步到 `cloud-managed` Project 名称；若用户本地自定义了名称（`customLocalName: true`）或为 `user-linked`，则保留本地名称。
  - **仓库 URL 变更**：以稳定 `cloudRepositoryId` 为主键，URL 变更不会误判为删除+新建；若本地 `origin` remote 与新 `canonicalCloneKey` 冲突，仅标记 `remote-mismatch` 提示用户核对，不自动改写 `.git/config`。
  - **本地并发编辑**：云端权威字段为 `repository_items` 目录元数据；本地权威字段为 `ProjectHostSetup` 本地路径、`local-only` 成员与本地 `ProjectConfig`，互不覆盖。
- **First-Class Citizens 兼容**：支持 `kind: 'folder'` 非 Git 目录，跨平台（macOS / Linux / Windows / WSL）复用 `Project.localWindowsRuntimePreference` 与 `ProjectHostSetup` 路径解析。

---

### 4.2 成员账号级（Member-Scoped）执行主机、内置 Host 与共享运行时

#### 1. 权限与数据库隔离模型升级（`040-member-execution-hosts.sql`；`039` 为 `039-workspace-repository-items.sql`）

| 操作 / 视图 | 现行规则 | 升级后规则 |
| --- | --- | --- |
| `pairExecutionHost` / `ensureExecutionHost` | `project.owner === identity.subject` | `project_members.status = 'active'`；写入 `execution_hosts.subject = identity.subject` 及 `capabilities`（含 `dispatchProtocolV2`） |
| `listExecutionHosts` | 按 `project_id` 返回全部主机 | **强制增加 `AND subject = $subject`**，任何成员只能查询到自己账号注册的主机 |
| `revokeExecutionHost` | 仅 `project.owner` | `execution_hosts.subject = identity.subject`（本人撤销自己的机器），触发运行中任务中止协议 |
| 权限/状态撤销联动（5 类触发源） | 仅 `project_members` 触发 `revoke_private_rooms` | 统一覆盖：项目成员撤销、私有房间访问撤销（`private_room_access.granted = false`）、项目归档（`projects.status = 'archived'`）、主机吊销、发起人取消（详见 4.4 节） |
| `check_room_cli_attempt` 与 `local_agent_dispatches` 约束 | 强制 `p.owner_subject = t.requested_by` | 强制 `t.requested_by` 属于 `visible_room_members` **且** `p.status = 'active'` **且** `h.subject = t.requested_by` **且** `d.requested_by = h.subject` **且**（凡进入确认态的任务）`d.confirmed_by = d.requested_by` |

#### 2. 桌面内置 Host 与远端 Linux/SSH CLI 共享运行时策略

1. **共享派发运行时模块（`src/shared/project-assistant-host/`，无 Electron 依赖）**：
   - 统一实现 `local_agent_dispatches` 协议客户端（长轮询/NOTIFY 唤醒、同主机 Lease 与 `claimEpoch` 心跳续约、进度/终态上报、撤销/取消 `abortDispatchIds` 处理）；
   - 统一实现本地持久化账本状态机与崩溃对账、确定性分支/Worktree 命名、`ReadOnlyExecutionPolicy` 与 `WorkspaceWritePolicy` 校验。
2. **桌面端内置 Host（`src/main/project-assistant/desktop-execution-host.ts`）**：
   - 随桌面工作空间登录态自动注册/保活（凭据按 `(apiOrigin, subject, projectId)` 隔离存储，登出或切号即停）；
   - 上报能力 `{ hostKind: 'desktop', dispatchProtocolV2: true, agents, readyRepositoryIds }`；
   - 接单后通过 `WorkspaceLocalProjectSync` + 原生 Worktree + `orchestration.workerStart` / `orchestration.workerStop` 执行。
3. **远端 Linux/SSH Headless CLI（`src/cli/project-worker.ts` 明确分期）**：
   - **Phase 3a（桌面优先，能力显式门禁）**：旧版单目录 `src/cli/project-worker.ts` 上报 `dispatchProtocolV2: false`。云端与手机/桌面 UI 在产品层与服务端**显式禁止**向旧 CLI 主机派发新版异步任务并给出清晰提示，绝不静默降级或错误路由。
   - **Phase 3b（远端 SSH 主机对齐）**：升级 `src/cli/project-worker.ts` 接入同一 `src/shared/project-assistant-host/` 运行时（配置 `cloudRepositoryId -> localPath` 映射、确定性 `git worktree add`、强制只读策略与撤销停机），上报 `dispatchProtocolV2: true`，使远端 Linux/SSH 主机获得与 Desktop 对等的单仓异步派发能力。

#### 3. 手机端与配对桌面端的账号一致性校验

升级 `src/main/runtime/rpc/methods/pairing/pairing.ts`：

- 新增 RPC 方法 `pairing.workspaceExecutionHost`（`permission: 'workspace'`, `share: 'not-shared'`，在 `teammate-method-classes.json` 中归为 `refused`）：
  - 入参：`{ apiOrigin: string, projectId: string, expectedSubject: string }`
  - 返回：`{ status: 'desktop-signed-out' }` | `{ status: 'subject-mismatch' }`（`apiOrigin` 或账号不一致均返回此值，不泄露桌面端账号隐私） | `{ status: 'unavailable' }`（Host 注册失败/暂不可用） | `{ status: 'ready', hostId, capabilities, readyRepositoryIds }`。
- 移动端 `mobile/src/workspaces/use-device-execution-hosts.ts` 据此校验并消除多终端 worker 选择弹窗。`expectedSubject` 为必填，**不存在绕过账号校验的 `pairing.projectWorkerIds` 回落路径**；`ready` 后手机只路由到该桌面内置 Host。

---

### 4.3 抗 Prompt Injection 的授权与机密性模型 + 统一异步执行引擎

#### 1. 输入侧：保守默认授权（不向模型开放免确认写通道）

- 桌面端 `AssistantComposer.tsx` 与移动端 `WorkspaceConversation.tsx` 提供**「本地执行」状态胶囊**：
  - 默认关闭；开启后默认为 `mode: 'inspect-only'`（仅允许生成只读探查提议）；
  - 成员可切换为 `mode: 'propose-modify'` 允许模型**提出**代码修改方案，但**在多人房间内不提供由模型自评放行的免确认写通道**。

```ts
export const LocalExecutionGrantSchema = z
  .object({
    hostId: z.string().uuid(),
    preferredAgent: z.enum(['auto', 'codex', 'claude', 'kimi', 'pi']).default('auto'),
    /** 默认 inspect-only；propose-modify 仅允许模型提出修改提议，多人房间内仍一律需独立确认 */
    mode: z.enum(['inspect-only', 'propose-modify']).default('inspect-only'),
    /** 可选：成员通过结构化 UI 限定本轮允许访问的稳定 repositoryId 白名单 */
    allowedRepositoryIds: z.array(z.string().uuid()).max(20).optional()
  })
  .strict()
```

- **若未携带 `localExecutionGrant`**：本次 Turn 为纯云端对话，不向模型暴露任何本地执行工具，也不会产生任何提议或派发。

#### 2. 路由上下文隔离、`ExecutionProposal` 服务端校验与确认门禁

为同时防住多人房间的**写篡改（完整性）**与**敏感代码外泄（机密性）**，执行以下四重硬门禁：

1. **Proposal 路由上下文隔离（防跨成员上下文诱导）**：
   - 生成本地执行 Proposal 的路由调用**默认只接收发起人 B 的当前消息 + 结构化仓库目录（`repository_items`）**，不将房间内其他成员的消息拼入自动执行决策输入。
   - 若用户明确引用了房间历史讨论（或模型需要依赖其他成员消息才能补全任务细节），则该次任务（**即使是 `inspect`**）**不得自动下发**，必须生成带有完整任务简报的 Proposal 并进入 `awaiting-confirmation`，由成员 B 审阅任务简报后确认。
2. **服务端全量校验与 `proposalHash` 计算（不信任模型自报值）**：
   - 模型工具仅提交结构化提议参数（`action`、`repositoryIds`、`taskTitle`、`taskPrompt`、`usesSharedRoomContext`）；**`hostId`、`executionPolicy`、`preferredAgent`、`gitDelivery`、`resultVisibility` 与 `proposalHash` 全部由服务端决定或重算**：
     - 强校验 `proposal.hostId === grant.hostId`（若模型参数包含 `hostId` 且不等直接拒绝；原则上服务端直接绑定 `grant.hostId`，防止模型选中同一账号名下的另一台电脑）；
     - 强校验 `host.subject === identity.subject`、`host.project_id === project.id`、`NOT host.revoked`、`host.capabilities.dispatchProtocolV2 === true`、`project.status === 'active'` 且 `identity.subject` 在 `visible_room_members` 中；
     - 强校验 `repositoryIds`（Phase 3a 首版长度固定为 1）全部属于当前项目的 `repository_items`，且若 `grant.allowedRepositoryIds` 存在则必须是其子集；
     - 若 `grant.mode === 'inspect-only'` 且模型调用 `modify`，服务端直接拒绝；
     - **由服务端对规范化后的完整 Proposal 计算 `proposalHash`**（绝不由模型申报）：
       ```text
       proposalHash = sha256(canonical_json({
          repositoryKeys,      // 各 repositoryId 对应的 canonicalCloneKey + repository_items 版本号；claim 时重验
         action,
         executionPolicy,     // inspect -> 'read-only'; modify -> 'workspace-write'
         repositoryIds,
         hostId,              // 固定 === grant.hostId
         preferredAgent,
         taskTitle,
         taskPrompt,
         gitDelivery,         // 默认 'local-worktree-only'
         resultVisibility     // inspect 默认 'requester-only'
       }))
       ```
3. **强制确认门禁（无模型自评绕过）**：
   - **多人房间内，所有模型生成的 `modify` 提议一律进入 `awaiting-confirmation`**。不以模型自报的 `risk === 'low'` 或 `scopeClarity === 'explicit'` 作为免确认条件。
     - （可选的免确认快速通道仅在未来满足以下全部硬条件时才考虑开放：单人私有房间 `human_members === 1` **且**房间历史无他人消息，或由用户通过结构化 UI 直接选择仓库与操作而非自然语言模型合成。）
   - **`inspect` 提议**：
     - 若未依赖其他成员消息（仅基于 B 当前消息 + 仓库目录）且目标是干净 `HEAD` 只读探查：允许直接进入 `queued` 异步执行，且**结果可见性强制为 `resultVisibility = 'requester-only'`**；
     - 若依赖了其他成员的房间消息（`usesSharedRoomContext === true`），或请求访问未提交主目录内容：强制进入 `awaiting-confirmation`，经成员 B 确认任务简报后才进入 `queued`。
   - **独立认证确认**：确认卡片明确展示目标仓库名、动作、执行策略、目标主机、完整任务简报、交付策略与结果可见范围；成员 B 点击确认调用 `confirmLocalDispatch(dispatchId, expectedProposalHash, requestId)`，服务端通过 `withOperationReceipt` 保证幂等，并强校验 `identity.subject === dispatch.requested_by`、`visible_room_members` 有效、项目未归档且 `expectedProposalHash === dispatch.proposal_hash` 后，才流转为 `queued`。
   - **“查 bug + 修改”复合请求**：全程异步。范围模糊或多人房间请求先以只读诊断执行（或确认简报后诊断），诊断摘要默认先仅向发起人展示并进入 `awaiting-confirmation`；发起人确认具体修改计划后，**创建新的 `modify` dispatch**（新 `proposalHash`、`workspace-write` 策略、独立 Worktree），诊断摘要作为其输入（不阻塞房间；策略与 Worktree 不同，不复用只读会话）。
4. **全异步释放房间锁 + `inspect` 默认私密防外泄**：
   - 无论 `inspect` 还是 `modify`，云端在 `local_agent_dispatches` 落盘后**立即输出 `local-dispatch-card` 并结束当前 Turn**，释放房间聊天锁。
   - **`inspect` 机密性边界**：只读探查完成后，结果摘要**默认仅对 `requested_by`（成员 B）可见**（`resultVisibility = 'requester-only'`），**绝不自动追加到共享房间**。成员 B 审阅无敏感信息后，可主动调用 `shareLocalDispatchResult(dispatchId, expectedResultDigest, requestId)`（同样仅限 `requested_by` 且经 `withOperationReceipt` 幂等）将摘要分享至房间。

#### 3. 强约束只读执行策略（`ReadOnlyExecutionPolicy`）与无损保护

`inspect` 必须在原生执行层与 `WorkerStartParams` 扩展显式 `executionPolicy: 'read-only' | 'workspace-write'`，并严格禁止破坏用户主工作区：

| 防护层 | `read-only`（`inspect` 强制生效） | `workspace-write`（`modify` 生效） |
| --- | --- | --- |
| **工作目录与主区保护** | **首选在基于 `HEAD` 创建的干净临时 Worktree（`git worktree add --detach`）或只读视图执行**，任务结束后移除该临时 Worktree——既隔离写风险，也避免默认暴露主目录中的未提交代码与 `.env` 等本地敏感文件。对非 Git 普通目录（`kind: 'folder'`）或用户显式确认查看未提交工作区的场景：执行前记录状态快照（`git status --porcelain=v1 -uall` / 目录摘要），结束后仅做**前后差异比对告警**；**云端 `inspect` 永远不得自动清理、reset 或回滚用户主工作区**。 | 强制在独立新建的确定性 Git Worktree 中运行，不触碰用户主工作区。 |
| **Setup Hooks** | 强制传 `setup: 'skip'`（复用 `WorkerStartParams.setup`），彻底禁用 `orca.yaml` / 初始化脚本。 | 遵循该 `Repo` 的 `hookSettings` 与 `setup` 策略。 |
| **Agent 权限与工具集** | 强制启用底层 Agent 只读沙箱/工具白名单（仅允许文件读取、目录列举、文本搜索；禁用文件写/编辑/补丁工具及任意写 Shell/Git 修改命令）；对不支持强制只读的 Agent 适配器执行 **Fail-Closed（拒绝启动）**。 | 遵循用户配置的 `AgentChatPermissionMode`（如 `ask` / `accept-edits`），需审批时上报 `awaiting-approval`。 |
| **MCP 与密钥** | **不注入**项目自定义写 MCP 服务器与 `ProjectConfig.secretConnectors` / 写密钥；仅挂载只读 `execution-context-mcp`。 | 注入该 `cloud-linked` Project 的隔离环境变量与只读 `execution-context-mcp`。 |

#### 4. 幂等模型、同主机 Lease/Fencing、`externalDispatchKey` 防重与崩溃恢复

1. **云端分层幂等模型**：
   - **模型创建派发去重**：`local_agent_dispatches` 设 `UNIQUE (attempt_id, tool_call_id) WHERE tool_call_id IS NOT NULL`，防止模型/网络重试产生多张派发单。
   - **状态变更操作去重**：`confirmLocalDispatch`、`cancelLocalDispatch`、`shareLocalDispatchResult`、`retryLocalDispatch` 全部复用现有 **`withOperationReceipt` / `project_assistant.operation_receipts`**（`operation-receipts.ts`），基于 `(subject, request_id)` + payload 指纹保证幂等，且**全部强校验 `identity.subject === dispatch.requested_by`**。
   - **重试执行尝试建模**：新增 **`project_assistant.local_dispatch_attempts`** 表记录每次执行尝试（`dispatch_id`、`attempt_number`、`host_id`、`claim_epoch`、`lease_expires_at`、`status`、`client_request_id`），并设 **`UNIQUE (dispatch_id, client_request_id) WHERE client_request_id IS NOT NULL`**。
2. **同主机 Claim Lease + Fencing（网络分区严禁自动跨主机重分配）**：
   - 本地任务绑定于特定机器的磁盘与 Worktree。Host 认领 `queued` 尝试时，云端绑定 `claimed_by_host_id`、递增 `claim_epoch` 并签发租约 `lease_expires_at = now() + 30s`；所有心跳、进度和终态上报必须携带 `(hostId, claimEpoch)`，过期 epoch 被拒（`409 fencing-conflict`）。
   - **网络分区恢复策略**：租约过期后，**绝不将任务自动重分配给另一台主机或同一主机的另一个新 worker**，而是将当前 `attempt` 置为 **`recovery-pending` / `outcome-unknown`**：
     - 原主机恢复联网后，先按本地账本与 Orchestration DB 对账该 `attempt` 的真实状态：
       - 若原 worker 仍在运行且任务未被撤销 -> 续约新 `claim_epoch` 继续上报；
       - 若原 worker 已在本地完成 -> 补报最终结果；
       - 若云端期间已转为 `revoking` / `cancelling` -> 立即调用 `orchestration.workerStop` 停止原 worker 并回报 `revoked` / `cancelled`；
       - 若原主机确认 worker 已异常死亡，或原主机长期离线经发起人确认放弃 -> 由发起人显式调用 `cancelLocalDispatch` 或 `retryLocalDispatch`（创建新 `attempt_number`）。
3. **原生 `externalDispatchKey` 唯一索引 + 崩溃恢复状态机（不复用 Bot Item `origin`）**：
   - 代码现状：`checkedWorkerOrigin`（`src/main/runtime/rpc/methods/bots-items-worker-origin.ts:13-27`，由 `worker-start-method.ts:86-89` 调用）仅允许 `bot-item:<uid>` 且要求 Bots 启用，其他前缀会直接抛出 `invalid_argument`。
   - **正确方案**：在 `WorkerStartParams` 与原生 Orchestration DB（`worker_dispatches`）新增独立的 **`externalDispatchKey?: string`**（格式如 `project-assistant:<dispatchId>:<attemptId>`），并在 SQLite `worker_dispatches` 表建立**部分唯一索引**（`CREATE UNIQUE INDEX worker_dispatches_external_dispatch_key_uidx ON worker_dispatches(external_dispatch_key) WHERE external_dispatch_key IS NOT NULL`），在数据库层保证同一云端派发尝试最多启动一个原生 worker。
   - **确定性命名与分阶段落盘**：
     - 分支名：`orca-pa/<dispatchId-short8>`；Worktree 名：`pa-<dispatchId-short8>`；
     - 本地持久化账本状态机：`received` -> `materializing` -> `worker-starting` -> `running` ->（`awaiting-approval` | `awaiting-input` | `awaiting-confirmation`）-> 终态（`completed` | `failed` | `cancelled` | `revoked`）；
     - 创建 Worktree 回调立即持久化 `worktreeId` / `branchName`；`orchestration.workerStart` 返回就绪回执立即持久化 `runId` / `taskId` / `nativeDispatchId` / `sessionId`；
     - 崩溃重启后，先按确定性 Worktree/分支名及 Orchestration DB `externalDispatchKey` 查询对账接管，绝不重复创建 Worktree 或重复启动 worker。
4. **明确监听原生 Orchestration 终态与非终态事件**：
   - `orchestration.workerStart`（`local-worker-start.ts:284-299`）返回仅表示 worker 就绪（`WorkerDispatchState: 'ready'`），不表示任务完成。
   - 本地执行器订阅原生 `agentOrchestrationChanged`（`agent-orchestration-change-notice.ts`），结合 `worker_dispatches.state`（`WorkerDispatchState`）、mailbox 事件（`worker_done` / `decision_gate` / `question` / `escalation`）及结构化会话状态上报：

| 原生 Orchestration / 会话状态 | 云端 `local_agent_dispatches` / `attempt` 状态 | 房间卡片与交互行为 |
| --- | --- | --- |
| `WorkerDispatchState = 'starting'` | `starting` | 展示正在准备 Worktree / 启动 Agent |
| `WorkerDispatchState = 'ready'` 且会话活跃 | `running` | 展示分支名、Worktree 名与实时阶段 |
| 会话等待工具权限审批 / `decision_gate` | `awaiting-approval`（非终态） | 提示发起人点击“打开本地会话”审批 |
| `question` 事件 / Agent 等待输入 | `awaiting-input`（非终态） | 提示发起人补充信息 |
| 诊断完成待确认修改 | `awaiting-confirmation`（非终态） | 展示诊断摘要（默认私密）与完整修改计划，待发起人独立确认 |
| 租约超时失联 | `recovery-pending` / `outcome-unknown`（非终态） | 等待原主机重连对账，不自动跨主机重分配 |
| `worker_done` (`succeeded`) / `WorkerDispatchState = 'succeeded'` | `completed`（终态） | `inspect` 默认仅发起人可见；`modify` 回写脱敏变更摘要与 Diff 统计 |
| `worker_done` (`failed`) / `'failed'` / `'abandoned'` | `failed`（终态） | 回写失败原因，发起人可显式重试 |
| `WorkerDispatchState = 'stopped'`（发起人取消） | `cancelled`（终态） | 标记已取消 |
| `WorkerDispatchState = 'stopped'`（权限/主机/房间/归档撤销） | `revoked`（终态） | 标记因权限或项目状态撤销中止 |

#### 5. 统一的 Git 交付边界

- **默认严格 `gitDelivery = 'local-worktree-only'`**：本地 Agent 完成代码修改与测试验证后，**仅保留在本地独立 Worktree 中的未提交改动（不自动 `git commit`、不自动 `git push`、不自动提 PR）**，由用户在 Orca Desktop Source Control 或 Orca Mobile 会话中审阅 Diff 后自行决定提交、推送或提 PR。
- **自动本地提交 / 自动 Push + Draft PR 为独立逐任务显式授权**：必须在确认卡片中单独勾选并锁入服务端计算的 `proposalHash`，绝不由 `propose-modify` 模式隐式包含。

---

### 4.5 补充：仓库 URL 信任、物化流程与运营约束（v4）

1. **URL 校验**：服务端与桌面端双重校验，仅 `https` / `ssh`；拒绝内嵌凭据、`ext::`、`file://`、以 `-` 开头的参数形态；clone 使用 `git clone --` 并禁用危险 transport。
2. **物化流程**：`readyRepositoryIds` = 已由成员确认并成功 clone/绑定的仓库；clone 使用成员本机已有 Git 凭据，失败原因仅本人可见；云端不持有凭据。
3. **Hooks 信任**：`cloud-managed` 仓库 hooks / setup 默认不信任，写模式执行前需成员对该仓库一次性授权。
4. **限流与配额**：每主机、每成员并发 dispatch 与队列长度上限，超限直接拒绝并提示。
5. **结果治理**：摘要大小上限、脱敏规则、云端保留期、审计日志（谁何时确认/取消/分享/撤销）。
6. **同账号多主机**：`grant.hostId` 失效（离线/吊销）时回落为纯云端对话并提示，不自动换机。
7. **回滚与灰度**：各 Phase 由 feature flag 保护，可单独关闭而不影响 legacy 路径。
8. **命名**：`UNIQUE (attempt_id, tool_call_id)` 中的 `attempt_id` 指生成 attempt，实现时改名 `generation_attempt_id`，与 `local_dispatch_attempts`（执行尝试）区分，并以一张状态机表声明两层状态及可变更方。

---

### 4.4 团队邀请、上下文治理与全场景运行中任务撤销协议

1. **成员角色模型**：在 `project_members` 增加 `role` 列（`owner` | `maintainer` | `member`，历史创建者为 `owner`，已有协作者为 `member`）：
   - `owner` / `maintainer`：管理邀请、房间可见范围、结构化仓库目录（`repository_items`）及项目上下文提案审批；
   - `member`：参与获授权房间讨论、提出上下文候选、绑定并调用**自己的**本地/远端执行主机。
   - 细则：角色变更仅 `owner` 可做且不能作用于其他 `owner`；`owner` 可移除 `maintainer`/`member`，`maintainer` 仅可移除 `member`，任何人不能移除 `owner`；`maintainer` 角色的邀请仅 `owner` 可创建；房间共享、房间成员列表与房间访问撤销仅 `owner`/`maintainer`，且 `maintainer` 不能撤销其他 `maintainer` 的房间访问。
2. **邀请流程**：支持邮箱定向邀请与有时效/限次项目邀请令牌（可设默认加入房间与随时吊销）。
   - 令牌仅以 SHA-256 摘要落库，`operation_receipts` 不保存明文；同一 `requestId` 重放会轮换出新令牌（旧令牌失效），已吊销邀请重放返回 `invitation-expired`；
   - 邮箱定向邀请单次使用并绑定账号邮箱；共享链接**不能**让曾被移除的成员重新加入（仅邮箱定向邀请可重新接纳）。
3. **全场景主动撤销与持续重验协议**：
   - **5 类统一撤销触发源**（同一数据库事务立即生效）：
     1. **项目成员资格撤销**（`project_members.status -> 'revoked'`）；
     2. **私有房间可见资格撤销**（`private_room_access.granted -> false`，即移出 `visible_room_members`）；
     3. **项目归档**（`projects.status -> 'archived'`）；
     4. **执行主机吊销**（`execution_hosts.revoked -> true`）；
     5. **发起人主动取消**（`cancelLocalDispatch`，仅限 `identity.subject === requested_by`）。
   - **云端处理**：
     - 匹配范围内的 `queued` / `awaiting-confirmation` 任务立即转终态 `revoked`（或 `cancelled`）；
     - 匹配范围内的 `claimed` / `starting` / `running` / `awaiting-approval` / `awaiting-input` / `recovery-pending` 任务转过渡态 `revoking`（或 `cancelling`），立即作废 `contextToken` 摘要并触发 `pg_notify`；
     - **持续重验**：主机每次 `poll`、`heartbeat`、`observe`、`report` 以及 `execution-context-mcp` 每次读取，都**重新校验 `projects.status = 'active'`、`NOT execution_hosts.revoked` 及 `visible_room_members`**；一旦不满足立即拒绝（返回 `403 host-revoked` / `403 room-access-revoked` / `409 dispatch-revoked` 并附带 `abortDispatchIds`）。
   - **本地主动停机**：
     - Desktop Host（以及 Phase 3b 的 Headless CLI）收到撤销推送或轮询/心跳拒绝响应后，**立即调用原生 `orchestration.workerStop`（`stopWorkerAndHelpers`）**（CLI 向子进程组发 `SIGTERM`/`SIGKILL`），停止对应运行中的 worker 及子 helper；
     - 停止完成后本地账本落终态 `revoked`/`cancelled`，云端通过受限的 revocation-ack 或服务端离线超时兜底（如 30s）收敛。**超时兜底仅表示“云端已撤销”，不代表本地已停止；UI 必须区分“已撤销”与“已确认停止”。**
   - **安全边界透明声明**：**撤销 `contextToken` 与停止本地 worker 只能阻止后续读取云端上下文、阻止继续修改本地代码及阻止结果回传，无法收回在撤销时刻之前已经被读取到该成员本机内存或磁盘中的历史上下文内容。**

---

## 5. 安全边界与系统不变量（Invariants）

实现必须满足以下 6 条硬性不变量：

1. **不变量 1（跨成员主机路由隔离 + 多人房间零未确认写副作用 + `inspect` 防外泄）**
   - **主机路由隔离**：任何任务的目标主机必须严格满足 `proposal.hostId === grant.hostId` 且 `h.subject === turn.requested_by`，在数据库层强约束。
   - **抗 Prompt Injection 写边界**：云端模型只能生成提议，不能自评放行修改。多人房间内所有模型生成的 `modify` 提议**一律进入 `awaiting-confirmation`**；服务端校验 `repositoryIds` 归属并自行计算覆盖完整 Proposal 字段的 `proposalHash`；未经发起人独立认证确认，主机无法认领执行。
   - **抗 Prompt Injection 读外泄边界**：自动 `inspect` 路由不纳入其他成员消息（需引用他人上下文时必须先经发起人确认任务简报）；`inspect` 默认在 `HEAD` 干净临时 Worktree 执行，且结果默认 **`requester-only`（仅发起人可见）**，分享至房间必须由发起人主动调用 `shareLocalDispatchResult`。
2. **不变量 2（只读探查的运行时安全边界与主工作区零破坏）**
   - `inspect` 通过显式 `executionPolicy: 'read-only'` 在运行时强制 `setup: 'skip'`、强制只读工具/沙箱（不支持则 Fail-Closed）、屏蔽项目自定义写 MCP 与密钥注入；首选 `HEAD` 干净临时 Worktree，永远不自动回滚或清理用户主工作区。
3. **不变量 3（个人主机隐私与路径隔离）**
   - `listExecutionHosts` 恒带 `WHERE project_id = $1 AND subject = $2`；房间共享消息与卡片绝不写入本机绝对路径、主机 bearer token 或本地环境变量。
4. **不变量 4（双端账号强校验与本地 Project 信任隔离）**
   - 手机调用配对电脑前必须经 E2EE RPC 核实 `(apiOrigin, subject)` 完全一致；本地同步默认创建独立 `cloud-linked` Project（复用底层 `Repo`），绝不静默绑定已有本地 Project 或继承其密钥/MCP/hooks，绝不删除 `local-only` 成员或本地磁盘代码。
5. **不变量 5（分层幂等、同主机 Fencing 与 `externalDispatchKey` 唯一防重）**
   - 云端按 `(attempt_id, tool_call_id)` 去重模型派发、按 `withOperationReceipt` 去重 `confirm`/`cancel`/`share`/`retry`、按 `local_dispatch_attempts(dispatch_id, client_request_id)` 去重重试；原生 Orchestration DB 对 `externalDispatchKey` 建唯一索引保证同一尝试至多一个原生 worker；租约超时进入 `recovery-pending` 由原主机对账，严禁自动跨主机重分配。
6. **不变量 6（全场景持续鉴权与运行中主动撤销）**
   - 项目成员撤销、私有房间访问移除、项目归档、主机吊销、发起人取消 5 类事件统一触发运行中任务中止（`orchestration.workerStop`）与 `contextToken` 立即失效，且每次 `poll`/`report`/上下文读取均实时重验项目状态与 `visible_room_members`（同时明确：无法收回撤销前已落盘到该成员本机的数据）。

---

## 6. 已拍板的关键架构决策

| 议题 | 最终决策 |
| --- | --- |
| **1. 本地 Project 映射策略** | 默认新建独立的 `cloud-linked` 原生 Project、复用底层 `Repo` 记录，不继承其他 Project 配置；关联已有本地 Project 必须经用户显式选择与确认；本地成员严格区分 `cloud-managed` 与 `local-only`。 |
| **2. “查 bug + 修改”复合请求** | 全程异步。多人房间中绝不依赖模型风险评级跳过确认；复合任务可先只读诊断（结果默认仅发起人可见），产出诊断与修改计划后进入 `awaiting-confirmation`，经发起人独立确认后创建新的 `modify` dispatch（新哈希、写策略、独立 Worktree），不复用只读会话。 |
| **3. 多仓修改形态** | Phase 3 首版严格限定**单仓**派发。真正耦合的跨多仓修改放在后续 Phase 3.5+，采用**一个原生 `#58069` Task Folder + 一张统一派发单**，不拆成互不协调的独立子派发。 |
| **4. Git 交付边界** | 默认严格 **`local-worktree-only`**（仅保留本地独立 Worktree 中的未提交改动，不自动 `git commit`、不自动 Push、不自动提 PR）。任何自动提交或自动 Push + Draft PR 必须是独立的逐任务显式授权并锁入 `proposalHash`。 |
| **5. `room_cli_stages` 演进去留** | 长期统一收敛到 `local_agent_dispatches`。现有 `@codex` 通过兼容适配层进入同一派发模型；待滚动升级完成后，退休绑定 active Turn 的 `room_cli_stages`，不长期维护两套状态机。 |

---

## 7. 分阶段落地计划、协议边界与验收场景

遵循“先补齐数据库层在线迁移、隔离同步与既有链路运行中撤销，再建设授权/机密性/异步/恢复底座，最后完成远端 SSH CLI 对齐与旧表退休”的顺序，拆分为 **4 个独立可合并阶段**：

### Phase 1：在线结构化仓库迁移（含触发器）+ 隔离式本地 `Project` 同步 + 桌面内置 Host

- **目标**：支持混合新旧云端节点与客户端无缝滚动升级，上线带稳定 `repositoryId` 的 `repository_items`，消除桌面 `localStorage` 映射与手动终端 CLI，完成双端账号一致性校验。
- **主要改动文件**：
  - 数据库与云端：新增 Expand SQL 迁移（`projects.repository_items JSONB` + 回填 + 防递归双写对账触发器，保留 `repositories text[]`）、`cloud/packages/project-assistant-contract/src/project.ts` & `operations.ts`（能力协商/独立仓库目录接口）、`cloud/apps/project-assistant/src/project-domain/projects.ts`（服务端重算 `canonicalCloneKey` + 项目内唯一校验 + 双写哨兵）、`cloud/apps/project-assistant/src/project-context/`；
  - 桌面主进程：`src/main/project-assistant/workspace-local-project-sync.ts`、`src/main/project-assistant/desktop-execution-host.ts`、`src/main/runtime/rpc/methods/pairing/pairing.ts`（`pairing.workspaceExecutionHost` + `teammate-method-classes.json` 标记 `refused`）；
  - 桌面与移动 UI：`src/renderer/src/components/project-assistant/WorkspaceRepositories.tsx`、`mobile/src/workspaces/use-device-execution-hosts.ts`。

### Phase 2：解除 `Owner-Only` + 成员级主机隔离 + 项目邀请 + 既有链路运行中主动撤销

- **目标**：支持邀请多成员协作，每位成员隔离管理自己的主机；在**既有 legacy run 与 `room_cli_stages` 链路**上落地全场景运行中主动撤销（不提前依赖 Phase 3a 的 `local_agent_dispatches` 表）。
- **主要改动文件**：
  - 数据库与云端：新增 SQL 迁移（`project_members.role`、邀请表、`execution_hosts` 成员隔离、针对 `project_members` / `private_room_access` / `projects.status` / `execution_hosts` 的退组/移房/归档联动触发器、更新 `check_room_cli_attempt`）、`project-execution.ts`、`execution-host-protocol.ts`、`room-cli-runs.ts`（每次 `poll`/`observe`/`settle` 重验项目活跃与 `visible_room_members`，撤销时返回 `403 host-revoked` / `409 run-revoked`）、`turn-commands.ts`、邀请管理接口；
  - 桌面主进程与 CLI：收到 legacy 撤销/拒绝信号时立即停止当前运行中的任务/子进程并回报状态对账；
  - 桌面与移动 UI：`AssistantComposer.tsx`、`mobile/src/workspaces/use-room-cli-intent.ts`、成员邀请管理 UI。

### Phase 3a：安全授权与机密性门禁 + 统一异步派发引擎 + `externalDispatchKey` 恢复 + 单仓原生 Worktree 执行（Desktop）

- **目标**：落地 `local_agent_dispatches` + `local_dispatch_attempts` 表、完整 `ExecutionProposal` 确认门禁、`inspect` 机密性隔离（`HEAD` 临时 Worktree + 默认 `requester-only`）、强制 `ReadOnlyExecutionPolicy`、同主机 Lease/Fencing、`externalDispatchKey` 唯一防重与全场景 `abortDispatchIds` + `orchestration.workerStop` 停机；对旧版 CLI 主机在能力与产品层显式门禁。
- **主要改动文件**：
  - 契约与云端：`LocalExecutionGrantSchema`、`ExecutionProposalSchema`、`local_agent_dispatches` 与 `local_dispatch_attempts` 表（含 `UNIQUE (attempt_id, tool_call_id)`、`UNIQUE (dispatch_id, client_request_id)`、`proposal_hash`、`result_visibility`、`claim_epoch`）、`confirmLocalDispatch` / `cancelLocalDispatch` / `retryLocalDispatch` / `shareLocalDispatchResult`（全部经 `withOperationReceipt` 幂等且仅限 `requested_by`）、路由隔离与工具调用、`local-dispatch-card` 消息部件、旧 `@codex` 兼容适配层；
  - 共享运行时与原生扩展：`src/shared/project-assistant-host/`、`src/shared/rpc-contract/orchestration/orchestration-worker-start-params.ts`（新增 `executionPolicy: 'read-only' | 'workspace-write'` 与 `externalDispatchKey`）、Orchestration DB 新增 `external_dispatch_key` 唯一索引、`agentOrchestrationChanged` + `worker_done` / `decision_gate` / `question` 监听与 `orchestration.workerStop` 联动；
  - 桌面与移动 UI：本地执行胶囊（默认 `inspect-only`）、确认卡片（展示完整简报/仓库/策略/主机/可见范围）、只读结果私密审阅与“分享到房间”按钮、一键跳原生 Worktree 会话。

### Phase 3b：远端 Linux/SSH CLI 对齐共享运行时 + 退休 `room_cli_stages`（后续 Phase 3.5+ 支持多仓 TaskFolder）

- **目标**：将 `src/cli/project-worker.ts` 接入同一 `src/shared/project-assistant-host/` 运行时，使远端无 GUI Linux/SSH 主机获得与 Desktop 对等的单仓异步派发、只读沙箱与主动停机能力；滚动升级完成后退休旧 `room_cli_stages` 与 `projects.repositories text[]`。

---

### 必测验收场景矩阵

| 编号 | 阶段 | 验收场景 | 通过标准 |
| --- | --- | --- | --- |
| **AC-1** | Phase 1 | 混合新旧云端服务与客户端滚动升级 | 旧客户端请求命中**旧云端节点**执行 `UPDATE projects SET repositories = $5::text[]` 时，数据库触发器同步更新 `repository_items`，**未变更 URL 的仓库** `repositoryId` 与 `description` 不丢失（旧路径改 URL 视为删+增）；非法 scheme / 内嵌凭据 URL 被拒绝；SQL 与 TS 规范化共享测试向量；旧客户端读取不触发 `ProjectSchema.strict()` 失败；服务端重算 `canonicalCloneKey` 并拒绝重复项；修改仓库 URL 保持同一 `repositoryId`。 |
| **AC-2** | Phase 1 | 本地 Project 同步与信任边界 | 默认新建独立 `cloud-linked` Project 并复用底层 `Repo`，不继承其他本地 Project 的环境变量/MCP/hooks；关联已有 Project 必须经用户显式确认；`local-only` 目录不受云端同步影响；云端删仓不删除本地代码或 Worktree；手机与桌面账号不一致时准确拦截。 |
| **AC-3** | Phase 2 / 3a | 多人隔离与全场景运行中撤销 | A/B 各自仅可见自己的主机；在成员 B 的本地 Agent 正在运行期间，分别触发：（a）移出项目、（b）仅移出当前私有房间（仍为项目活跃成员）、（c）项目归档、（d）吊销 Host -> 云端立即作废 `contextToken` 并在下一次 `poll`/`report` 实时拦截，B 的本地执行器调用 `orchestration.workerStop`（Phase 2 停止 legacy run）终止 worker 及 helper，状态收敛为 `revoked`。 |
| **AC-4** | Phase 3a | 房间 Prompt Injection 防御（写篡改 + 读外泄阻断验证） | （a）**防写篡改**：成员 A 在房间写入恶意指令；成员 B 开启 `propose-modify` 发送正常消息 -> 模型不得绕过确认修改任何代码（即使模型自报低风险），必须停在 `awaiting-confirmation`；强制校验 `proposal.hostId === grant.hostId` 与 `repositoryId` 归属；篡改任意 Proposal 字段均导致 `proposalHash` 校验失败。<br>（b）**防读外泄**：成员 A 在房间诱导读取 B 本机敏感配置/未提交代码；成员 B 开启 `inspect-only` 发送正常消息 -> 自动路由不采纳 A 的恶意指令（依赖他人上下文必须先经 B 确认简报）；即使 B 执行了 `inspect`，结果默认 `requester-only`，**A 在房间内看不到任何探查输出**，除非 B 主动点击分享。 |
| **AC-5** | Phase 3a | 只读 `inspect` 真实边界、主目录零破坏与非阻塞房间 | 成员 B 发起只读 `inspect`：云端 2 秒内出卡片并释放房间锁，**执行期间 A、C 可立即在房间发言不排队**；本地优先在 `HEAD` 干净临时 Worktree 运行并强制 `setup: 'skip'` + 只读沙箱 + 无项目写 MCP；**预先在用户主目录构造 staged、unstaged、untracked 文件后执行 `inspect`，所有原有文件与状态 100% 完好无损（绝不自动清理或回滚）**。 |
| **AC-6** | Phase 3a | 崩溃重启幂等、网络分区对账与操作幂等 | （a）在写账本后、建 Worktree 未记录 `worktreeId` 前、调 `workerStart` 前后分别强杀桌面进程重启，并叠加模型工具重试 -> 借助 `UNIQUE (attempt_id, tool_call_id)` 与原生 DB `externalDispatchKey` 唯一索引对账恢复，**不产生重复派发单、不产生第二个 Worktree、不启动第二个 worker**。<br>（b）模拟主机断网导致租约超时 -> 云端转入 `recovery-pending` 而**不跨主机重分配**，原主机恢复联网后对账续约或收敛；过期 `claimEpoch` 被拒。<br>（c）重复提交 `confirm` / `cancel` / `share` / `retry` 经 `withOperationReceipt` 与 `local_dispatch_attempts` 幂等返回，非 `requested_by` 调用一律拒绝。 |
| **AC-7** | Phase 3a | 完整端到端与严格默认交付边界 | 成员 B 在手机输入*“目前移动端有哪些 bug，帮我定位并修改”* -> 异步诊断（默认仅 B 可见）后进入 `awaiting-confirmation`；B 确认后由新 `modify` dispatch 完成修改与验证，**仅保留本地独立 Worktree 未提交改动（无自动 commit / push / PR）**，手机与桌面均可一键跳转原生 Worktree 会话。 |
| **AC-8** | Phase 3a/3b | 远端 Linux/SSH 主机门禁与对齐 | Phase 3a 验证旧版 CLI 主机在能力与产品层被显式禁用新版异步派发并给出清晰提示；Phase 3b 验证升级后的远端 SSH CLI 主机完成与 Desktop 对等的单仓异步 `inspect`/`modify`、只读隔离、崩溃恢复与运行中撤销停机。 |

---

## 8. 实现状态与评审记录（Phase 1 / Phase 2 / Phase 3a / Phase 3b，2026-12-09）

### 8.1 已落地且与设计一致的部分

- **仓库目录**：`039-workspace-repository-items.sql` 新增 `repository_items` + 回填 + 防递归双写触发器；分支 A 保留未删仓库的 `repositoryId`/`name`/`description`/`defaultBranch`/`roleHint`，并**按 `canonicalCloneKey` 合并重复项后反向重建 `repositories`**，保证两列一致；分支 B 使用事务内哨兵，触发器仅改写 `NEW`，无递归。服务端始终重算 `canonicalCloneKey` 并拒绝重复，未知的客户端 `repositoryId` 不被信任，改 URL 保持 `repositoryId`，更新使用 `FOR UPDATE` + `expectedRevision`。
- **接口**：`listProjectRepositories` / `updateProjectRepositoryItems`（整表替换语义，省略字段回到默认值，不做合并）；仅 `owner`/`maintainer` 可编辑（`member` 返回 `not-found`），legacy `updateProject` 的 `repositories` 修改也对 `maintainer` 开放。旧客户端仅在显式 opt-in 时才收到 `memberRole` / `repositoryItems`。
- **URL 与分支规则**：`https://`（无 userinfo）或 `ssh://git@host/...`；拒绝 query/fragment/空白/控制字符、以 `-` 开头的 host；`defaultBranch` 复用 Git ref 名校验（拒绝 `--upload-pack=...`、`a..b` 等）。桌面端 `cloneWorkspaceRepository` 二次校验同一规则。`canonicalCloneKey` 上限放宽为 8192，避免旧节点写入的长 URL 使整个项目的仓库列表解析失败。
- **SQL/TS 规范化共享测试向量**：Postgres 测试对同一组向量同时断言 SQL 函数与 TS `canonicalCloneKey`/`deriveRepositoryName`。
- **模型侧**：上下文快照只注入 `repositoryId`/`name`/`description`/`defaultBranch`/`roleHint`；原“从对话添加仓库”的模型工具 `orca_add_workspace_repository` 已删除。
- **本地 Project 同步**：默认独立 `cloud-managed` Project；关联已有本地 Project 需显式确认，且**一个本地 Project 只能被一个 `(apiOrigin, subject, cloudProjectId)` 绑定**（防两个云端项目互相改名/裁剪成员）；`local-only` 成员不受影响；云端删仓不删本地；`remote-mismatch` 仅提示且不进入 `readyRepositoryIds`。
- **桌面内置 Host**：凭据按 `(apiOrigin, subject, projectId)` 隔离，加密落盘；登出/切号停止全部 Host（凭据保留在磁盘），**应用启动与每次登录时为已同步项目自动拉起 Host**；轮询异常被捕获并按退避重试，不会静默停摆。Phase 1/2 的桌面 Host 与旧 CLI 均上报 `dispatchProtocolV2: false`。
- **成员隔离与撤销触发器**（`040-member-execution-hosts.sql`）：6 处 Owner-Only 已解除；`listExecutionHosts` 恒按 `subject` 过滤；成员撤销触发器在同一事务内吊销该成员全部 `execution_hosts`（覆盖 contribution-review 的 revoke-member 与行删除路径，防止重新加入后旧 token 复活）；房间访问撤销与实时重验统一使用 `COALESCE(plan_work.version, current_version)` 定位房间。
- **Legacy 撤销信号**：Phase 2 的 legacy 协议使用 `activeRunIds`（Host 上报仍在运行的 run，最多 32 个）/ `abortRunIds` / `revokedRuns`，而非 Phase 3a 的 `abortDispatchIds`。桌面与 CLI 均上报 `activeRunIds`，云端对仍在列表中的已撤销 run 重复下发，避免响应丢失导致漏撤销。**`poll` 被 `403/409`（成员移除、主机吊销、项目归档）拒绝时不附带 abort 列表，客户端必须视为“中止该 Host 全部运行中任务”。**

### 8.2 提前落地的 Phase 3a 原生能力

- `WorkerStartParams.executionPolicy`、`externalDispatchKey` 与 Orchestration schema v56（部分唯一索引）已实现；旧版本可打开 v56 数据库。
- 重复 `externalDispatchKey` 在创建 Worktree 前即以 `request_mismatch`（携带已存在的 dispatch ID）拒绝，运行时**不自动接管**；接管/对账由 Host 本地账本负责，失败尝试的 key 不复用，重试必须使用新的 `attemptId`。
- `read-only` 当前拒绝：`--on`（远端）、`--terminal`、非 claude/codex Agent、回落为终端会话，以及 `externalDispatchKey` + `--on`；强制 `setup: 'skip'`、Ask 权限、无 MCP/skills/项目 env 与 secrets；重试与 `send` 跟进继承只读策略。
- **已补齐（Phase 3a）**：新增 `worktree: 'new-detached'`（`git worktree add --detach <path> <base|HEAD>`，零新分支、零主检出污染），停止/释放/启动失败时自动清理该临时 Worktree；对既有脏 Worktree 或非 Git 文件夹工作区默认拒绝 `executionPolicy: 'read-only'`（除非显式声明 `allowExistingWorktreeReadOnly: true`）。

### 8.3 Legacy run 撤销的“已撤销 / 已确认停止”区分

`040-member-execution-hosts.sql` 在 `project_assistant.execution_runs` 与 `project_assistant.room_cli_stages` 上同时记录两组正交时间戳，严格区分“云端已撤销”与“本地执行器已确认停止”：

1. **云端事务内立即撤销（`revoked_at` + `revocation_reason`）**：
   - 项目成员移除、私有房间访问撤销、项目归档、执行主机吊销与发起人取消/退休 Turn 五类触发源在同一数据库事务内调用 `revoke_active_executions(...)` / `retire_room_cli_stages()`：
     - 立即将 `context_digest` / `digest` 转移到 `revoked_context_digest` / `revoked_digest` 并置空，使 `execution-context-mcp` 后续读取实时返回具名 `403`/`409` 错误；
     - 若任务仍处 `queued`（从未被主机认领），直接设置 `revocation_stopped_at = clock_timestamp()`（`stopConfirmed: true`）；
     - 若任务已进入 `claimed` / `running`，`revocation_stopped_at` 保持 `NULL`（`stopConfirmed: false`），并通过 `pg_notify('orca_execution_revocation', ...)` 唤醒长轮询。
2. **轮询投递、`activeRunIds` 重发与 30s 离线超时收敛**：
   - `poll` 响应通过 `abortRunIds` 与 `revokedRuns: [{ runId, code }]` 下发未确认撤销记录（`revocation_stopped_at IS NULL`），并绝不将“未出现在 `activeRunIds` 中”视为本地已停止的证明。
   - 超过 30 秒仍未收到主机确认时，`convergeTimedOutRevokedRuns` 将云端任务状态收敛为终态（`phase = 'failed', verdict = 'exited'` / `phase = 'revoked'`），但**不写入 `revocation_stopped_at`**，保持 `stopConfirmed: false`；只要主机仍在 `activeRunIds` 中上报该任务，云端会继续重发撤销指令。
3. **受限 Stop-Ack 通道与本地进程树确认**：
   - 桌面内置 Host 与 `src/cli/project-worker.ts` 仅在确认本地子进程组（含崩溃重启后的 `process.json` 孤儿进程树）完全退出后，才调用 `{ kind: 'fail', runId, evidence: 'Stopped locally after revocation: <code>' }`。
   - 服务端 `execution-host-protocol.ts` 在主机/成员/归档门禁前单独放行匹配 `id = $1 AND host_id = $2 AND revoked_at IS NOT NULL` 的受限 stop-ack（即使主机刚被吊销，仍允许其为名下已撤销任务补交最后一次停止确认，主机关停阶段限时 5s best-effort），写入 `revocation_stopped_at` 并将 `stopConfirmed` 置为 `true`。
4. **契约与 UI 呈现**：
   - `getPlanExecution` 在显式传入 `includeRevocation: true` 时返回 `revocation: { code, stopConfirmed }`；桌面端 `PlanExecution.tsx` 与移动端 `WorkspaceTask.tsx` 在 `stopConfirmed === false` 时显示告警态 *“Revoked — waiting for local stop”*，收到本地 stop-ack 后切换为静默态 *“Stopped after revocation”*，严格遵循不夸大声明（No Overclaiming）原则。

### 8.4 Phase 1 / Phase 2 评审遗留项处理进展

| 项 | 处理状态 | 当前实现说明 |
| --- | --- | --- |
| 主机吊销后自动重新配对 | **已解决** | 收到 `403` / `host-revoked` / `forbidden` / `project-archived` 等显式撤销响应时写入本地加密吊销墓碑（跨重启保留），阻止 `ensureHostForProject` 与手机配对 RPC 静默重注册；仅在桌面端点击 *Re-enable desktop host*（`reenableHost`）时清除墓碑重新配对。 |
| 仓库就绪的逐仓确认 | **已解决** | `cloud-managed` 模式下自动按 `canonicalCloneKey` 匹配到的本地 `Repo` 初始状态为 `pending-confirmation`（不进入 `readyRepositoryIds`），须经成员在桌面端显式确认（`confirmRepository` 或主动绑定/克隆）后才标记 `ready`。 |
| `cloud-managed` hooks 信任 | **已解决** | 本地绑定记录持久化 `hooksTrusted`（默认 `false`）；未显式点击 *Trust setup hooks* 授权前，云端派发的本地写模式 Worktree 默认跳过仓库 setup hooks（`setup: 'skip'`）。 |
| 多仓项目的 legacy job | **由 Phase 3a 接替** | legacy job 不带仓库 ID，固定在第一个 ready 仓库运行；Phase 3a 统一按稳定 `repositoryId` 派发。 |
| 关联已有 Project 的预览 | **已解决** | `ExistingLocalProjectLinkPreview` 单独拆分并展示 `envVarNames`（`ProjectConfig.envVars`），与 `secretNames`、`mcpServerNames`、`hookRepos` 分列核对。 |
| 邀请默认房间 | **已解决** | `ProjectInvitationsPanel.tsx` 支持创建邀请时勾选默认加入的非 General 房间并在列表展示房间数；`acceptProjectInvitation` 对 `owner` 与 `maintainer` 统一通过 `visible_room_members` 重验房间可见性。 |
| `shareProjectRoom` / `grantRoomMember` | **已解决** | `maintainer` 调用 `grantRoomMember` 强制要求目标已是项目 `active` 成员（禁止绕过邀请拉新人或复活已移除成员），直接拉人兼容路径仅限 `owner`。 |
| 成员邮箱可见性 | **已解决** | `listProjectMembers` 与 `listProjectRoomMembers` 的 `memberLabels` 对 `owner` 与负责邀请管理的 `maintainer` 开放邮箱显示，普通 `member` 仍脱敏隐藏。 |
| Checkpoint 校验使用实时仓库列表 | **已解决** | `verifyCheckpointSnapshot` 校验快照创建时固化在 `project-data` 中的 `repositories` 列表而非实时查询可变 `projects.repository_items`，消除并发改仓或混部期间的 `invalid-input` 误败。 |
| SQL 规范化与 WHATWG URL 的边角差异 | **已接受并收窄** | 写入侧 `GitRepositorySchema` 已限制标准 `https://`（无 userinfo）与 `ssh://git@...`，SQL 与 TS 共享规范化测试向量；非标准数字 IPv4 等仅在旧节点直写时按删+增对账。 |
| 新增 `ErrorCodeSchema` 枚举 | **已解决** | HTTP 错误响应由客户端 `safeParse` 按状态码兜底；`getTurn` 与 `/turns/:turnId/events` 通过 `x-orca-revocation-errors: 1` 协商，未携带该头的旧客户端自动降级收到兼容错误码 `'forbidden'`。 |
| 本地化 | **持续补齐** | 桌面端 `en.json`、`protected-copy-keys.json` 及移动端中英文关键文案已同步补齐，其余语种随常规翻译流程合入。 |

### 8.5 Phase 3a 已落地能力与 Phase 3b 剩余范围

1. **云端 041 异步派发引擎与安全门禁（`041-local-agent-dispatches.sql`）**：
   - 新增 `turns.local_execution_grant`、`local_agent_dispatches`、`local_dispatch_attempts`、`local_dispatch_audit_events`（遵循最小权限运行时角色，开启 RLS，无运行时 `DELETE`），并将成员移除、房间访问撤销、项目归档、Host 吊销、Turn 取消/退休 5 类触发源统一接入主动撤销管线与 `pg_notify('orca_execution_revocation', ...)`。
   - Mastra 模型工具 `propose_local_dispatch` 支持非阻塞派发：创建卡片后立即完成当前 Turn 释放房间并发，服务端独立判定 `usesSharedRoomContext`、重算绑定 `canonicalCloneKey` 与 `projectRevision` 的 `proposalHash`，强制所有 `modify` 提案以及引用他人房间上下文的 `inspect` 提案停在 `awaiting-confirmation`。
   - 只读 `inspect` 结果默认 `requester-only`（服务端对房间其他成员脱敏隐藏 `summaryText`、`taskPrompt` 与 `hostLabel`），支持发起人校验 `expectedResultDigest` 后主动 `shareLocalDispatchResult`，并支持 `compoundModifyAfterInspect` 或手动触发后续 `modify` 提案；摘要入库前自动剥离本机用户目录路径与 Bearer 凭据。
   - 认领租约（30s）超时仅转入同主机 `recovery-pending`（绝不跨主机重分配），通过递增 `claimEpoch` 拦截过期回写，并提供受限 `ack-dispatch-stop` 通道精确维护 `revocation.stopConfirmed`。
2. **无 Electron 共享运行时与桌面内置 Host V2 接入（`src/shared/project-assistant-host/` & `src/main/project-assistant/`）**：
   - 落地 `local-dispatch-naming.ts`（`pa-<short8>` / `orca-pa/<short8>` / `project-assistant:<dispatchId>:<attemptId>`）、原子持久化恢复账本 `local-dispatch-ledger.ts`、V2 协议客户端 `local-dispatch-protocol-client.ts` 与崩溃恢复/续租控制器 `local-dispatch-controller.ts`。
   - `DesktopExecutionHost` 在接入原生 `OrcaRuntimeService` 时上报 `dispatchProtocolV2: true`，按只读临时 Worktree（`new-detached` + `setup: 'skip'`）或独立分支 Worktree（`new-top-level` + `hooksTrusted` 门禁，`local-worktree-only` 不自动 commit/push/PR）调用原生 `startWorker`，监听 `db.crewChanges`（`worker_done` / `decision_gate` / `question`），并在收到撤销指令时立即调用 `stopWorkerAndHelpers` 终止整个 Worker/Helper 树后回执 `ack-dispatch-stop`。
   - 新增桌面 Local Sync `resolveDispatchTarget` 与手机配对 E2EE RPC `pairing.workspaceDispatchTarget`（校验 `apiOrigin` 与 `expectedSubject`），无需将本机 `worktreeId` / `sessionId` 上传云端即可在双端打开原生会话。终端 Worker 快照携带来自 `agent_terminal_handle` 的可选 `ptyId`，桌面解析目标时动态读取该精确身份；内嵌预览不按 Worktree 猜测或任意选择 PTY，旧账本与 CLI Worker 可缺省该字段。
3. **桌面与移动端交互（`AssistantComposer`、`LocalDispatchCard`、`WorkspaceConversation`）**：
   - 双端输入框提供本地执行模式胶囊（`Off` / `Inspect only` / `Propose changes`），显式拦截 `dispatchProtocolV2 === false` 的旧版 CLI Worker 并给出升级/桌面端提示；`LocalDispatchCard` 在 `SecuritySurface` 中披露本地用户权限与 Worktree 非 OS 沙箱边界，支持确认、取消、停止、重试、分享房间与生成修改提案。桌面终端型 dispatch 在房间旁打开可调整宽度的内嵌终端面板，并提供“打开 Worktree”进入原生会话；聊天型 dispatch 仍通过 `activateAndRevealWorktree` 打开原生会话，移动端使用 `/h/[hostId]/session/[worktreeId]`。面板读取失败必须显示持久错误与重试入口。
4. **Agent 首次粘贴启动可靠性**：
   - Kimi 的 draft-paste readiness 使用 alt-screen 内圆角 Composer 顶边作为标记，并保留 bracketed-paste quiet fallback，避免静默启动期间丢弃首次粘贴；scanner 回归向量覆盖该信号。
5. **Phase 3b 已落地能力（远端 Linux/SSH CLI 对齐共享运行时 + 退休旧表/旧列，已完成两轮独立只读 Review 与修复）**：
   - **远端无 GUI Linux/SSH CLI 对齐**：`src/cli/project-worker.ts` 通过 `src/cli/project-worker-v2.ts`、`src/cli/project-worker-repo-map.ts`、`src/cli/project-worker-dispatch-executor.ts`、`src/cli/project-worker-dispatch-lifecycle.ts`、`src/cli/project-worker-dispatch-record.ts` 与 `src/cli/project-worker-dispatch-process.ts` 接入同一 `src/shared/project-assistant-host/` 运行时，上报 `dispatchProtocolV2: true`、受支持的 V2 Agent（过滤 `pi`）与经 `git rev-parse --is-inside-work-tree` 校验的 `readyRepositoryIds`；支持 `--repo <uuid>=<path>`、`--repo-map <file>`、`ORCA_PROJECT_WORKER_REPOS` 与持久化 `repositories.json` 映射，并在 `pairExecutionHost` 连接契约中透传 `projectId`。
   - **对等隔离、上下文与恢复边界**：`inspect` 强制在干净 `HEAD --detach` 临时 Worktree 执行（不触碰主工作区、Claude `--strict-mcp-config`/`--settings {"disableAllHooks":true}`/`--permission-mode plan`/`--tools Read,Glob,Grep`、Codex `-c mcp_servers={}`、过滤非白名单环境变量、通过 `--` 隔离提示词参数、不支持的 Agent 执行 Fail-Closed、仅向本派发隔离注入 `orca_task` 只读上下文 MCP Token 且落盘 `0o600` 并在结束/停机后回收）；`modify` 在独立分支 Worktree 执行并剥离 `GH_TOKEN`/`GITHUB_TOKEN`/askpass 凭证、强制校验完成前后 `HEAD === baseHeadSha`（Fail-Closed 执行 `local-worktree-only`）；同步原子持久化 PID 与退出码（不凭输出文件存在误判成功）、等待整个 POSIX 进程组静默后才结算/清理、处理异步 spawn `error`、周期性 `sweepPendingCleanups` 重试残留清理；撤销/停机时即使账本缺失或未记录 `nativeDispatchId` 也会通过 `stopByDispatchId` 核实双端进程停止后才回报 `ack-dispatch-stop`。
   - **退休旧表与旧列（`042-retire-legacy-room-cli-and-repositories.sql`）**：本版本仅替换 `revoke_active_executions`（移除旧表引用，同时完整保留 `execution_context_grants` 过期失效与 `execution_runs.verdict = 'unverifiable'` 语义）并接入 Turn 取消/退休对 `local_agent_dispatches` 的按 Turn 撤销；遗留表 `room_cli_stages`/`room_cli_runs` 及其触发器/函数、`projects.repositories text[]` 旧列与双写触发器 `sync_project_repository_items` **保留不 DROP**（线上库尚在 038，本次部署一次性执行 039→042，同版本内 DROP 不可逆），实际 DROP 推迟到全部部署升级完成后的后续版本；`repository_items JSONB` 仍为唯一权威数据源（旧列由保留触发器继续镜像，新代码不再读写），显式 `@codex`/`@kimi` 命令通过 `room-cli-runs.ts` 兼容适配层收敛至异步 `local_agent_dispatches`（不阻塞房间），并同步重写 `room-cli-runs.postgres.test.ts` 与 `member-execution-revocation.postgres.test.ts` 对齐 V2 契约。
   - **后续规划（Phase 3.5+）**：真正耦合的跨多仓修改（单个原生 `#58069` TaskFolder + 单张统一派发单）按第 6 节决策留待后续演进。

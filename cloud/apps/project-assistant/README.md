# 项目助手业务服务

本包将 P01/P02 自有身份与项目、P03 模型、P05 持久化生成、P06 上下文/快照、P07 记忆同步、P08 聊天提取与候选、P09 方案版本和 P12 通知接入同一生产服务。启动配置控制模型、记忆和发布器；缺失能力明确不可用。完整 MVP 仍待验收，实际结果见 P14 证据。没有部署或迁移现有共享服务器。

## 安装、构建与测试

两个 workspace 独立安装。cloud 使用 pnpm 10.34.6，桌面使用 pnpm 12.8.1；以各自 `packageManager` 为准。支持 Node 24，实测版本和命令结果见[证据](../../docs/project-assistant-evidence/P00.md)。

在 `cloud/`：

```sh
pnpm install --frozen-lockfile
ORCA_BACKGROUND_LAUNCH=1 pnpm --filter @orca-cloud/project-assistant build
ORCA_BACKGROUND_LAUNCH=1 pnpm --filter @orca-cloud/project-assistant typecheck
ORCA_BACKGROUND_LAUNCH=1 pnpm --filter @orca-cloud/project-assistant-contract typecheck
ORCA_BACKGROUND_LAUNCH=1 pnpm test:project-assistant
ORCA_BACKGROUND_LAUNCH=1 pnpm --filter @orca-cloud/project-assistant start
```

服务的 `prebuild`、`pretypecheck` 和 `pretest` 先构建 contract；build 还把正式 SQL 复制到 `dist/postgres/sql/`。`test:project-assistant` 同时运行契约和服务测试。普通测试不需要账号或外部服务；未配置真实测试库时，PostgreSQL 用例会跳过，不能算真实数据库验收通过。

在仓库根目录：

```sh
pnpm install --frozen-lockfile
ORCA_BACKGROUND_LAUNCH=1 pnpm run build:packages
ORCA_BACKGROUND_LAUNCH=1 pnpm tc:node
ORCA_BACKGROUND_LAUNCH=1 pnpm test src/shared/project-assistant-contract.test.ts
ORCA_BACKGROUND_LAUNCH=1 pnpm run check:code-quality:changed
```

桌面使用 `file:cloud/packages/project-assistant-contract`，不把整个 cloud workspace 加入桌面包图。安装后的包包含独立 tsconfig 和源码，桌面先构建 process-host，再构建安装的 contract，最后构建主应用；无需先安装 cloud。修改 contract 后重新运行根目录安装，刷新本地包副本。

contract 固定 Zod 3.25.76，仅依赖 Zod，不导入 Hono、Electron、pg 或 provider。根目录构建脚本解析 pnpm 包的真实路径，防止编译源码时错误解析到桌面的 Zod 4。调用者使用导出的 schema 的 `parse`/`safeParse` 与派生类型，不用桌面的 `z.infer`、`extend` 或 `instanceof ZodError` 组合另一版本的 schema。跨边界传 JSON，不传 schema 实例。

真实测试分别要求独立 PostgreSQL 测试库、自有 Auth 测试环境或模型配置。缺少必需配置时，显式真实测试入口返回 `not-executed` 和非零退出码：

```sh
ORCA_BACKGROUND_LAUNCH=1 pnpm --filter @orca-cloud/project-assistant test:postgres
ORCA_BACKGROUND_LAUNCH=1 pnpm --filter @orca-cloud/project-assistant test:real-auth
ORCA_BACKGROUND_LAUNCH=1 pnpm --filter @orca-cloud/project-assistant test:real-model
ORCA_BACKGROUND_LAUNCH=1 pnpm --filter @orca-cloud/project-assistant test:real-memory
```

PostgreSQL 测试的 `PROJECT_ASSISTANT_TEST_DATABASE_URL` 必须指向名为 `project_assistant_p02_*` 的隔离控制库；测试账号需要创建和删除临时数据库/角色的权限。每个套件再建立随机数据库及独立 migration/runtime 角色，结束后清理，不能用共享业务库运行此测试。Auth 配置见 [身份说明](src/identity/README.md)，模型验证见 [模型适配说明](src/conversation-agent/README.md)。MemoryCore 真实入口仍由 P04/P07 接管。

## 配置和现有路由

| 配置                                       | 默认        | 约束                                                       |
| ------------------------------------------ | ----------- | ---------------------------------------------------------- |
| `PROJECT_ASSISTANT_HOST`                   | `127.0.0.1` | `127.0.0.1`、`::1` 或显式 `0.0.0.0`                        |
| `PROJECT_ASSISTANT_PORT`                   | `4319`      | 1–65535 的整数；空字符串无效                               |
| `PROJECT_ASSISTANT_DATABASE_URL`           | 无          | 业务 runtime 角色的 PostgreSQL URL，包含数据库和显式用户名 |
| `PROJECT_ASSISTANT_AUTH_ISSUER`            | 无          | 与自有 Auth 的 issuer 完全相同                             |
| `PROJECT_ASSISTANT_AUTH_AUDIENCE`          | 无          | `authenticated`                                            |
| `PROJECT_ASSISTANT_AUTH_JWT_SECRET`        | 无          | 仅服务端使用的 HS256 密钥，至少 32 字符                    |
| `PROJECT_ASSISTANT_MIGRATION_DATABASE_URL` | 无          | 仅显式迁移命令读取的独立 migration 角色 URL                |

业务数据库与三项 Auth 配置全部缺省时保持 health-only 模式；只配置一部分或填空值会启动失败，不静默回退。配置错误不包含输入值，启动/迁移失败日志只包含固定事件名。业务启动只连接 runtime 数据库，检查角色权限与正式迁移 001–011 的版本、名称、checksum 完全一致；旧库、缺权限或台账不符明确拒绝启动，不读取 migration URL、不自动迁移。`SIGTERM`/`SIGINT` 先 abort generation/memory/publisher，再停止 HTTP 接收新连接；五秒后关闭残留 HTTP/SSE，等待所有后台 Promise 结束，最后释放 pool。重复 stop 共享同一个关闭过程。后台循环意外失败记录固定事件和 worker 名称，并关闭其余 worker 与 HTTP；Node 入口设置非零退出码，不能留下看似正常的无后台服务。

| 路由                                                                                                   | 含义                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`                                                                                         | 进程存活，固定服务名与契约版本；不代表依赖就绪                                                                                           |
| `GET /v1/project-assistant/capabilities`                                                               | 协议 v1、能力说明 v1；health-only 为 `unverified`；enabled 模式按配置报告 adapter 支持；语义召回须显式启用验证协议，多人仍 `unsupported` |
| `POST /v1/project-assistant/operations/listProjects`                                                   | 已认证账号的项目分页                                                                                                                     |
| `POST /v1/project-assistant/operations/createProject`                                                  | 创建项目、唯一 owner、幂等回执                                                                                                           |
| `POST /v1/project-assistant/operations/updateProject`                                                  | 改名/恢复/归档；存在活动 turn 时归档返回 409 `active-turn`                                                                               |
| `POST /v1/project-assistant/operations/listConversations`                                              | 成员授权后的对话分页                                                                                                                     |
| `POST /v1/project-assistant/operations/createConversation`                                             | 对话、稳定 thread/resource 与服务端参与者                                                                                                |
| `POST /v1/project-assistant/operations/listMessages`                                                   | 成员/参与者授权后的消息分页；不提供绕过 turn 的写消息路由                                                                                |
| `POST /v1/project-assistant/operations/getContext` / `patchContext` / `restoreContext` / `getSnapshot` | 正式背景、版本、实际输入快照；均重新鉴权                                                                                                 |
| `POST /v1/project-assistant/operations/submitTurn` / `getTurn` / `cancelTurn` / `retryTurn`            | 持久化生成；缺模型时 submit/retry 返回 501，不写入 queued turn                                                                           |
| `GET /v1/project-assistant/turns/:turnId/events`                                                       | 已提交 SSE 事件补读，不重新调用模型                                                                                                      |
| `POST /v1/project-assistant/operations/listPlans` / `listPlanVersions` / `getPlanVersion`              | 方案和不可变版本读取；生成/修订通过 turn mode                                                                                            |
| `POST /v1/project-assistant/projects/:projectId/changes`                                               | 持久通知日志补读；发布器未配置仍可按权限补读                                                                                             |
| `POST /v1/project-assistant/operations/listProposals` / `resolveProposal`                              | 查询候选背景，按预期版本接受或拒绝；旧版本冲突不得覆盖新背景                                                                             |
| 其他                                                                                                   | 404，统一 `{ error: ApiError }`，没有业务占位成功结果                                                                                    |

业务动作仅在 enabled 模式注册，要求 Bearer token，输入使用公共 OperationSchemas。成功返回领域对象，失败返回 `{ error: ApiError }`；404、401、400 和版本/幂等冲突保持公共契约语义。退出后 refresh 被撤销，但已签发 access JWT 在 exp 前仍有效，详见身份说明。

## 显式迁移与最小运行权限

正式注册表 `src/postgres/migrations.ts` 记录正式迁移 001–011 及各自 SHA-256；SQL 保存在 `src/postgres/sql/`，未改写既有历史。迁移执行器校验版本连续性、SQL 内容及已应用台账，使用数据库级互斥和逐版本事务，不会重复应用或悄悄接受改写过的历史。

先由部署负责人在独立数据库中准备 migration 角色和 runtime 角色。migration 角色拥有业务 schema/表；runtime 必须不是 superuser、BYPASSRLS、CREATEROLE、CREATEDB 角色，也不能直接或经成员关系拥有业务 schema/数据库。启动检查发现权限不符或 schema 尚未初始化时拒绝启动。业务授权由服务端事务实现，业务 schema 不直接暴露给客户端；此处不宣称实现 RLS。

在受控环境中注入 `PROJECT_ASSISTANT_MIGRATION_DATABASE_URL` 后显式执行：

```sh
ORCA_BACKGROUND_LAUNCH=1 pnpm --filter @orca-cloud/project-assistant migrate
```

迁移命令只接受专用 URL，没有 runtime URL 回退。执行后由部署负责人向 runtime 角色授予 `project_assistant` schema 的 USAGE、业务表 SELECT/INSERT/UPDATE 和序列 USAGE；另授予 `public.project_assistant_migrations` 的 **SELECT** 以完成只读版本检查，不授予其 INSERT/UPDATE/DELETE、DDL 或角色管理权限。凭据只存在受控环境，不写在命令行、源码或报告中。启动服务使用 runtime URL 与 Auth 配置；不要为了省略显式迁移步骤而把 migration/admin 账号作为运行账号。

早期鉴权集成证据见 [integration-backend.md](../../docs/project-assistant-evidence/integration-backend.md)；当前正式组合与后台验证见 [integration-runtime.md](../../docs/project-assistant-evidence/integration-runtime.md)。共享库的迁移和部署仍由 P13 单一负责人安排。

## 可选运行能力与配置样例

下面是变量名和非秘密示例。数据库、Auth 签名、模型与 MemoryCore/publisher 密钥由部署环境注入，不把真实值写入仓库或命令历史。完整基础配置后，可独立选择模型、记忆与通知发布器；任何组件只配置一部分会拒绝启动。

```dotenv
PROJECT_ASSISTANT_HOST=127.0.0.1
PROJECT_ASSISTANT_PORT=4319
# 受控环境注入 PROJECT_ASSISTANT_DATABASE_URL 和 PROJECT_ASSISTANT_AUTH_JWT_SECRET
PROJECT_ASSISTANT_AUTH_ISSUER=https://identity.example.invalid/auth/v1
PROJECT_ASSISTANT_AUTH_AUDIENCE=authenticated
# 启用模型还需注入 PROJECT_ASSISTANT_ANTHROPIC_API_KEY
PROJECT_ASSISTANT_MODEL=glm-5.3
PROJECT_ASSISTANT_ANTHROPIC_BASE_URL=https://open.bigmodel.cn/api/anthropic/v1
PROJECT_ASSISTANT_MODEL_TIMEOUT_MS=120000
# 提取阶段独立上限，默认 4000，允许 1–8000；完整 MVP 多条背景验收使用 8000
PROJECT_ASSISTANT_EXTRACTION_OUTPUT_TOKENS=8000
PROJECT_ASSISTANT_INPUT_TOKENS=24000
PROJECT_ASSISTANT_CONTEXT_TOKENS=12000
PROJECT_ASSISTANT_OUTPUT_TOKENS=8000
PROJECT_ASSISTANT_GENERATION_LEASE_MS=30000
# 启用记忆还需注入 PROJECT_ASSISTANT_MEMORY_API_KEY
PROJECT_ASSISTANT_MEMORY_URL=https://memory.example.invalid
PROJECT_ASSISTANT_MEMORY_SERVICE_ID=project-assistant
PROJECT_ASSISTANT_MEMORY_RECALL_MODE=semantic
# 仅连接已验证扩展时启用；缺省保持 semantic unsupported
# PROJECT_ASSISTANT_MEMORY_SEMANTIC_PROTOCOL=orca-semantic-v1
PROJECT_ASSISTANT_MEMORY_TIMEOUT_MS=10000
# 启用发布器还需注入 PROJECT_ASSISTANT_REALTIME_SERVICE_ROLE_KEY
PROJECT_ASSISTANT_REALTIME_PUBLISH_URL=https://realtime.example.invalid/api/broadcast
PROJECT_ASSISTANT_REALTIME_TENANT_HOST=realtime-dev
PROJECT_ASSISTANT_REALTIME_ALLOW_INSECURE_HTTP=false
```

以上只是配置示例，不会连接这些服务，也不是已部署/已验证的环境。模型复用现有 Anthropic 协议 adapter 和 token counter；每个实际对话使用数据库的 thread/resource，完整背景、受控历史、指定旧方案和核验记忆经 P06 组装，再由 P05 领取检查后持久化。P08 对本轮新消息提取背景：明确且有原文依据的决定可以保存，试探性内容保留为候选。用户也可通过 patchContext 手动修改背景。

模型未配置时不启动生成 worker，submit/retry 明确 501，既有 turn 仍可读取或取消。记忆未配置时不启动同步 worker，快照记录 `degraded/unsupported`；配置后同步处理正式上下文和当前背景版本中已完成的讨论，使用不同的来源类型；讨论不会因此成为正式背景。semantic 还须显式设置 `PROJECT_ASSISTANT_MEMORY_SEMANTIC_PROTOCOL=orca-semantic-v1` 并连接[验证扩展](../../infra/project-assistant/memory-core/README.md)，否则保持 unsupported。每次写入、对账和检索仍须返回实际向量证明；旧服务没有该证明时不会被当成语义成功。显式 keyword 仅证明 L0 关键词能力。capabilities 的 supported 指当前配置的 adapter 操作，不是远端健康探针或完整 A18/A19 验收。

通知日志始终与项目/对话/背景/生成/方案同事务提交；发布器可缺省，此时保留日志等待后续发布，HTTP 补读仍可用。Realtime 的服务端 publish URL 与桌面订阅 URL 分开；当前自部署内网 HTTP 必须明确设 `PROJECT_ASSISTANT_REALTIME_ALLOW_INSECURE_HTTP=true`，仍需单独部署私有频道策略，不由业务迁移自动修改 Supabase。各 worker 只在 server 成功监听后启动；任何异常退出由统一生命周期监督。

`test:postgres` 现在运行全部 `.postgres.test.ts`，含正式生产 config/server/HTTP 组合。测试使用独立数据库和 loopback HTTP 模型/MemoryCore/发布 fixture；真实模型 SDK 和传输边界可执行，但不冒充真实外部模型、Auth 服务、Realtime 或 MemoryCore 语义验收。

## 契约约定

公共类型和 runtime schema 只在 `@orca-cloud/project-assistant-contract` 定义，服务内部端口在 `src/ports/`。本版本冻结调用形状，真实 provider 能力仍需 P03/P04 探针确认，不以 `unverified` 推断支持。

- 身份主体是自有 Supabase 的 UUID；`IdentitySchema.parse` 只检查结构，**不证明登录有效**。P01 验证 issuer/audience/签名/有效期后才构造 Identity。所有资源 ID 和 requestId 均为有语义品牌的 UUID，成员、参与者和消息作者保留独立字段。生产创建唯一 owner，第二名人类只允许隔离 fixture；P02 在授权与数据库约束中实施。
- 写动作带 `requestId`，按已认证 subject 与请求 ID 去重。指纹为 SHA-256 小写十六进制；同键同输入返回原结果，同键不同动作或不同输入返回 `idempotency-conflict`。用户文本保留原文；字符限额只是 wire 防护，不代替 token 预算。
- 对象归属、来源真实性和版本有效性由业务边界校验，schema 校验不能替代授权。所有输入对象严格拒绝未知字段；renderer 不能提交作者、身份、URL、路径、SSH 主机或服务密钥。项目不依赖 Git 或文件夹。
- 项目 `revision`、方案版本和 attempt number 从 1 开始；上下文 version 0 表示初始版本。修改带预期版本。恢复旧背景生成新版本，不能覆盖历史。
- `TurnMode` 区分聊天、新方案和指定版本修订。停止与重试必须带 `expectedAttemptId`；重试创建新 attempt，不复制用户消息。租约、代次与 worker ID 留在服务内部。
- SSE `id` 为 `<turn UUID>:<sequence>`，通过 `SseEventIdSchema` 解析。sequence 从 1 开始，在同一 turn 的所有 attempts 中单调递增；0 表示从头补读。客户端携带 `Last-Event-ID`，只读取严格大于该序号的已提交事件。游标不能用于另一个 turn。序号是安全整数，不接受指数、小数或前导零。
- `checkpoint.text` 为该 attempt 已提交的完整累计文本，不是需要拼接的 delta。客户端按 turn/sequence 去重，attempt 变化时替换显示。断线只补读，不重新调用模型；过期游标返回 `cursor-expired`，再鉴权读取 turn 和历史。持久化与重连行为由 P05 实现。
- 快照包含正式背景、可验证记忆及来源版本、历史原文、当前消息、指定方案、最终模型输入、模型和模板标识、输入哈希、预算与计数器版本。实际用量记录在 attempt 和方案版本；P03/P06 核验最终 provider 输入，不允许框架额外补旧历史。
- 记忆查询区分语义与关键词；降级结果携带原因且没有有效记录。写入超时返回 `unverifiable`，不宣告未写入；P07 对账、来源过滤和删除标记负责阻止旧内容恢复。
- `ProjectAssistantBridge` 是 main/preload 给 renderer 的类型接口，领域方法来自 `OperationSchemas`；身份方法来自 `AuthOperationSchemas`。方法返回 `Result<T>`，订阅返回本地取消函数。桌面由 P10 main/preload 接线，在 main 校验输入、响应与会话代次，并在退出/切换账号时终止旧订阅。
- HTTP 错误使用 `ApiErrorSchema` 和 `ERROR_HTTP_STATUS`；bridge 将错误包装为 `{ kind: 'error', error }`。未知能力/协议不能静默成功；破坏性变更升级 contractVersion。P12 通知只发项目 ID、序号和变更种类，正文必须通过业务 API 重新鉴权补读。

内部四个端口分别定义结构化提取/计数/流式输出/AbortSignal、记忆写查删及降级、受领取权限约束的提交、快照组装。P03 对接后，结构化提取成功结果同时返回 `extraction` 与 `usage`，调用方可以将本次提取及实际用量一同持久化；它不通过额外回调传播用量，也不改变远程 wire 契约。`GenerationCommitPort.commit` 必须在同一事务中检查成员资格、当前 attempt、代次、取消和租约，然后写入；不能先检查再另开事务写。检查点序号由提交方分配。

## 调用样例

```ts
import {
  SubmitTurnSchema,
  type ProjectAssistantBridge
} from '@orca-cloud/project-assistant-contract'

const input = SubmitTurnSchema.parse({
  conversationId: '11111111-1111-4111-8111-111111111111',
  requestId: '22222222-2222-4222-8222-222222222222',
  text: '按已保存的项目背景生成首版方案。',
  mode: { kind: 'new-plan', title: '首版实现方案' }
})

// submitTurn 先处理本轮背景提取；手动编辑使用 patchContext。
async function submit(assistant: ProjectAssistantBridge) {
  return assistant.submitTurn(input)
}
```

可执行正反例在 contract 的 `src/contract.test.ts`；桌面包消费用例在根目录 `src/shared/project-assistant-contract.test.ts`。后续任务沿用这一套 schema，不复制类型到自己的工作目录。

## 真实业务总验收入口

`ORCA_BACKGROUND_LAUNCH=1 pnpm --filter @orca-cloud/project-assistant test:real-business`
在独立本机 PostgreSQL 中启动正式 HTTP 服务，使用真实 Auth 和模型重复三轮：聊天保存背景、重启读回、新对话生成方案、修订及旧版本不变。检查实际 provider 输入与方案正文格式；缺配置退出 1，不视为通过。

所需变量、清理边界、A01–A20 判定及剩余门槛见 [P14 总验收](../../docs/project-assistant-evidence/P14.md)。该入口不包含 Electron、真实语义记忆、Realtime 或 A16 用户审阅。

指定真实项目时，另设 `PROJECT_ASSISTANT_REAL_BUSINESS_CASE_FILE` 和 `PROJECT_ASSISTANT_REAL_BUSINESS_ARTIFACT_DIR`。案例 JSON 包含 `id`、`projectName`、`initialMessage`、`contextTerms`、`planRequest`、`planTerms`、`revisionRequest`，可选 `tentativeMessage`、`revisionContextTerm` 和 `acceptanceBaseline`（经手动背景 API 保存）。`repetitions` 默认 3，允许 1–3，结果明确记录执行次数。入口创建私有结果子目录，保存生成正文、快照与实际模型输入；默认终端日志不打印真实项目正文。将案例及结果目录排除于 Git，使用外部环境注入凭据。

实际方案仍须逐份内容审阅，关键词断言不代表业务可用性。当前 MVP 的代理业务验收见 [真实项目报告](../../docs/project-assistant-evidence/P14-current-mvp-business.md)。

需验证用户显式重试路径时，可设置 `PROJECT_ASSISTANT_REAL_BUSINESS_RETRY_ONCE=1`。脚本只对一次 `model-failed` 调用原有 `retryTurn`，保留失败事件和各次终态，并检查 turn 与用户消息 ID 不变；默认不重试。发生过恢复的运行不能记为无失败连续通过。

未确认讨论的真实客户端三轮验证与背景版本失效记录见[讨论记忆客户端记录](../../docs/project-assistant-evidence/P14-client-discussion.md)。项目背景页通过 `getMemoryStatus` 独立显示索引同步状态；保存回执不等待索引完成。

## Workspace 专属云端 agent

迁移 011 为每个新建及已有 workspace 建立一个独立的上下文管理 agent 对话，保留 General 和已有消息。客户端把它显示在 Rooms 上方，默认打开并直接对话。它复用服务端生成 worker，按同一 workspace 的正式背景和带来源的讨论记忆回答，没有新增本地进程、定时任务或外部工具。

agent 和各 room 的原始聊天都保存在 PostgreSQL。已完成的用户消息和 agent 回复通过现有同步 worker 写入配置的 TencentDB MemoryCore，再经原消息、作者和当前背景版本核验后用于召回。讨论进入记忆不等于成为正式背景，后者仍使用明确决定提取、手动保存或接受候选的流程。详见[记忆说明](src/project-memory/README.md)。

更新现有服务前，用专用 migration 角色运行上文的 migrate 命令，再启动包含迁移 011 的新服务。不要只更新迁移注册表或 SQL 文件，服务与 contract 包也需要一起构建。未配置模型或记忆的环境仍会明确报告对应能力不可用。

# 项目助手业务服务

本包在 P00 契约与服务骨架上接入 P01 自有 Auth 鉴权及 P02 项目、对话、消息读取。完整配置后，Node 入口开放六个受保护的业务动作。P03 模型适配器可独立验证，但尚未接入持久化生成；P05 等后续能力不因此宣告完成。没有部署或迁移现有共享服务器。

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

业务数据库与三项 Auth 配置全部缺省时保持 health-only 模式；只配置一部分或填空值会启动失败，不静默回退。配置错误不包含输入值，启动/迁移失败日志只包含固定事件名。业务启动只连接 runtime 数据库并检查权限，不读取 migration URL、不创建 schema、不执行迁移。`SIGTERM`/`SIGINT` 停止监听、释放 runtime 连接池；五秒后强制关闭仍存活的 HTTP 连接。

| 路由                                                       | 含义                                                                                |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `GET /healthz`                                             | 进程存活，固定服务名与契约版本；不代表依赖就绪                                      |
| `GET /v1/project-assistant/capabilities`                   | 协议 v1、能力说明 v1；模型、记忆和语义召回为 `unverified`，多人入口为 `unsupported` |
| `POST /v1/project-assistant/operations/listProjects`       | 已认证账号的项目分页                                                                |
| `POST /v1/project-assistant/operations/createProject`      | 创建项目、唯一 owner、幂等回执                                                      |
| `POST /v1/project-assistant/operations/updateProject`      | 改名/恢复；归档在 P05 接入前返回 501 `unsupported-capability`                       |
| `POST /v1/project-assistant/operations/listConversations`  | 成员授权后的对话分页                                                                |
| `POST /v1/project-assistant/operations/createConversation` | 对话、稳定 thread/resource 与服务端参与者                                           |
| `POST /v1/project-assistant/operations/listMessages`       | 成员/参与者授权后的消息分页；不提供绕过 turn 的写消息路由                           |
| 其他                                                       | 404，统一 `{ error: ApiError }`，没有业务占位成功结果                               |

业务动作仅在 enabled 模式注册，要求 Bearer token，输入使用公共 OperationSchemas。成功返回领域对象，失败返回 `{ error: ApiError }`；404、401、400 和版本/幂等冲突保持公共契约语义。退出后 refresh 被撤销，但已签发 access JWT 在 exp 前仍有效，详见身份说明。

## 显式迁移与最小运行权限

正式注册表 `src/postgres/migrations.ts` 固定版本 1、名称 `project-domain` 和 SHA-256；SQL 是 `src/postgres/sql/001-project-domain.sql`。迁移执行器校验版本连续性、SQL 内容及已应用台账，使用数据库级互斥和逐版本事务，不会重复应用或悄悄接受改写过的历史。

先由部署负责人在独立数据库中准备 migration 角色和 runtime 角色。migration 角色拥有业务 schema/表；runtime 必须不是 superuser、BYPASSRLS、CREATEROLE、CREATEDB 角色，也不能直接或经成员关系拥有业务 schema/数据库。启动检查发现权限不符或 schema 尚未初始化时拒绝启动。业务授权由服务端事务实现，业务 schema 不直接暴露给客户端；此处不宣称实现 RLS。

在受控环境中注入 `PROJECT_ASSISTANT_MIGRATION_DATABASE_URL` 后显式执行：

```sh
ORCA_BACKGROUND_LAUNCH=1 pnpm --filter @orca-cloud/project-assistant migrate
```

迁移命令只接受专用 URL，没有 runtime URL 回退。执行后由部署负责人向 runtime 角色授予 `project_assistant` schema 的 USAGE、业务表 SELECT/INSERT/UPDATE 和序列 USAGE；不授予迁移台账访问、DDL 或角色管理权限。凭据只存在受控环境，不写在命令行、源码或报告中。启动服务使用 runtime URL 与 Auth 配置；不要为了省略显式迁移步骤而把 migration/admin 账号作为运行账号。

本地后端集成与构建产物证据见 [integration-backend.md](../../docs/project-assistant-evidence/integration-backend.md)。共享库的迁移和部署仍由 P13 单一负责人安排。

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
- `ProjectAssistantBridge` 是 main/preload 给 renderer 的类型接口，领域方法来自 `OperationSchemas`；身份方法来自 `AuthOperationSchemas`。方法返回 `Result<T>`，订阅返回本地取消函数。没有注册 IPC 或修改 preload 全局。P10 必须在 main 校验输入、响应与会话代次，并在退出/切换账号时终止旧订阅。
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
  text: '记住：首版只做单人。按这个范围出方案。',
  mode: { kind: 'new-plan', title: '首版实现方案' }
})

// P10 提供实际 bridge；P00 仅验证输入和方法类型。
async function submit(assistant: ProjectAssistantBridge) {
  return assistant.submitTurn(input)
}
```

可执行正反例在 contract 的 `src/contract.test.ts`；桌面包消费用例在根目录 `src/shared/project-assistant-contract.test.ts`。后续任务沿用这一套 schema，不复制类型到自己的工作目录。

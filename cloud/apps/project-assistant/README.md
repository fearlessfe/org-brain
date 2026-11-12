# 项目助手 P00 基线

本包只提供 Node 服务骨架、配置边界、共享契约和内部端口。业务入口、数据库迁移执行器、身份验证、模型和 MemoryCore 适配器由 P01–P12 实现。没有部署或修改现有服务器。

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

服务的 `prebuild`、`pretypecheck` 和 `pretest` 先构建 contract；`test:project-assistant` 同时运行契约和服务测试。普通测试不需要账号或外部服务。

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

真实测试入口已注册，但尚无真实测试实现，以下命令明确打印 `not-executed` 并退出 1，不会假装通过：

```sh
ORCA_BACKGROUND_LAUNCH=1 pnpm --filter @orca-cloud/project-assistant test:postgres
ORCA_BACKGROUND_LAUNCH=1 pnpm --filter @orca-cloud/project-assistant test:real-model
ORCA_BACKGROUND_LAUNCH=1 pnpm --filter @orca-cloud/project-assistant test:real-memory
```

P02/P05/P06、P03、P04/P07 分别接管这些入口，配置缺失也必须明确失败。

## 配置和现有路由

| 配置 | 默认 | 约束 |
| --- | --- | --- |
| `PROJECT_ASSISTANT_HOST` | `127.0.0.1` | `127.0.0.1`、`::1` 或显式 `0.0.0.0` |
| `PROJECT_ASSISTANT_PORT` | `4319` | 1–65535 的整数；空字符串无效 |

P00 不读取数据库、模型或 Auth 密钥，后续任务按需新增配置验证。配置错误仅报告字段名，启动失败日志只有固定事件名。`SIGTERM`/`SIGINT` 停止监听，最多等待五秒关闭连接。

| 路由 | 含义 |
| --- | --- |
| `GET /healthz` | 进程存活，固定服务名与契约版本；不代表依赖就绪 |
| `GET /v1/project-assistant/capabilities` | 协议 v1、能力说明 v1；模型、记忆和语义召回为 `unverified`，多人入口为 `unsupported` |
| 其他 | 404，统一 `{ error: ApiError }`，没有业务占位成功结果 |

统一路由注册在 `src/app.ts`。迁移注册表在 `src/postgres/migrations.ts`，目前为空；P02 添加版本、名称、校验和、SQL 和已应用记录机制。现有 postgres-schema 的 DDL 工具不能替代有序升级迁移。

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
import { SubmitTurnSchema, type ProjectAssistantBridge } from '@orca-cloud/project-assistant-contract'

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

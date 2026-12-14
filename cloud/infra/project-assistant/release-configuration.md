# 业务服务发布配置清单

清单对应现有 `config.ts`、`backend-runtime-configuration.ts` 与各 adapter 的生产解析器。值由部署负责人注入，不提交真实 `.env`。离线预检使用同一解析器，仅输出预算及迁移摘要。

## 发行与基础设施

| 项目           | 记录与约束                                                                                    |
| -------------- | --------------------------------------------------------------------------------------------- |
| 发行目录       | 完整 Git SHA、cloud lockfile SHA-256、Node 24 实测版本、pnpm 10.34.6、contract 及服务构建产物 |
| 基础服务       | 复用现有 Compose 固定 digest，保留卷；记录现场 digest，不更新或重建                           |
| 模型           | 显式固定 `PROJECT_ASSISTANT_MODEL`；GLM 已验证的是 `glm-5.3`，真实完整业务仍需验收            |
| 运行与迁移角色 | 同一数据库，不同角色；离线预检核对 URL/角色分离并列出需授权表与视图，`--verify-runtime-grants` 及服务启动核验全量表/视图/序列最小权限 |
| 恢复           | 同一备份 SHA-256、完成时间、迁移版本及真实业务读回结果                                        |

## runtime 私有配置

运行配置不得包含 `PROJECT_ASSISTANT_MIGRATION_DATABASE_URL`。完整开发预检要求业务、模型、记忆及实时发布均显式启用；health-only 与部分能力运行仍是服务支持的模式，但不能作为完整发布准备通过。

| 变量                                             | 默认及限制                                                                                   |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `PROJECT_ASSISTANT_HOST`                         | `127.0.0.1`；开发预检仅接受 `127.0.0.1` 或 `::1`                                             |
| `PROJECT_ASSISTANT_PORT`                         | `4319`，整数 1–65535                                                                         |
| `PROJECT_ASSISTANT_DATABASE_URL`                 | 机密；PostgreSQL runtime URL，显式用户名和数据库                                             |
| `PROJECT_ASSISTANT_AUTH_ISSUER`                  | 自有 Auth 的确切 issuer URL，不能使用 Orca Cloud 身份                                        |
| `PROJECT_ASSISTANT_AUTH_AUDIENCE`                | 固定 `authenticated`                                                                         |
| `PROJECT_ASSISTANT_AUTH_JWT_SECRET`              | 机密；至少 32 字符，仅服务端                                                                 |
| `PROJECT_ASSISTANT_ANTHROPIC_API_KEY`            | 机密；非空，仅服务端                                                                         |
| `PROJECT_ASSISTANT_MODEL`                        | 必填非空模型名，最多 200 字符                                                                |
| `PROJECT_ASSISTANT_ANTHROPIC_BASE_URL`           | 默认 Anthropic HTTPS；GLM 使用已验证 Anthropic 兼容入口，不含用户名、密码、query 或 fragment |
| `PROJECT_ASSISTANT_PI_CHAT_DIRECTORY`            | 可选，普通聊天室每房间一个 Pi SQLite 文件的绝对目录。配置后启用多人排队与进程恢复。 |
| `PROJECT_ASSISTANT_MODEL_TIMEOUT_MS`             | 默认 120000，1–300000                                                                        |
| `PROJECT_ASSISTANT_EXTRACTION_OUTPUT_TOKENS`     | 默认 4000，整数 1–8000；聊天背景提取的独立输出上限，不受正文 output 配置替代                 |
| `PROJECT_ASSISTANT_INPUT_TOKENS`                 | 默认 24000，1–200000                                                                         |
| `PROJECT_ASSISTANT_CONTEXT_TOKENS`               | 默认 12000，1–200000，且不超过 input                                                         |
| `PROJECT_ASSISTANT_OUTPUT_TOKENS`                | 默认 16000，1–16000                                                                            |
| `PROJECT_ASSISTANT_GENERATION_LEASE_MS`          | 默认 30000，100–300000                                                                       |
| `PROJECT_ASSISTANT_REALTIME_PUBLISH_URL`         | 必填发布 URL；HTTPS，或显式启用内网 HTTP；无凭据、query、fragment                            |
| `PROJECT_ASSISTANT_REALTIME_SERVICE_ROLE_KEY`    | 机密；仅服务端，1–8192 字符                                                                  |
| `PROJECT_ASSISTANT_REALTIME_TENANT_HOST`         | 可选 tenant Host，最多 253 字符                                                              |
| `PROJECT_ASSISTANT_REALTIME_ALLOW_INSECURE_HTTP` | 默认 `false`；现有开发内网可显式 `true`，不代表公开 HTTP 获准                                |

## 普通聊天室的 Pi 存储

先应用业务迁移 034，并用现有授权命令更新 runtime 角色。把 `PROJECT_ASSISTANT_PI_CHAT_DIRECTORY` 指向仅服务账号可读写的持久卷，例如 `/var/lib/orca/pi-chat`。运行同一数据库的生成进程须在同一主机使用同一份支持 SQLite 文件锁的持久卷。一间房间首次打开后会在 PostgreSQL 登记其 SQLite 身份，便于发现挂错卷。备份与恢复时将业务库和 Pi 目录作为一组，在停止写入时一并保全。

配置生效后，新提交的普通聊天按房间排队。Workspace Agent 和方案生成使用原有执行流程。停用前先排空已入队的 Pi 对话，保留房间存储供再次启用。

## 项目成果物存储

迁移 044 增加项目成果物、不可变版本和任务提交关联。生产使用 S3 兼容私有桶，并同时配置 `PROJECT_ASSISTANT_DELIVERABLE_S3_ENDPOINT`、`..._BUCKET`、`..._REGION`、`..._ACCESS_KEY_ID`、`..._SECRET_ACCESS_KEY`；临时凭证可另配 `..._SESSION_TOKEN`。桶必须允许桌面来源对签名 URL 执行 PUT/GET，并允许视频 Range 读取；凭据只进入服务端，公开访问保持关闭。

本地开发可改配 `PROJECT_ASSISTANT_DELIVERABLE_LOCAL_ROOT`、`PROJECT_ASSISTANT_DELIVERABLE_PUBLIC_URL` 和至少 32 字符的 `PROJECT_ASSISTANT_DELIVERABLE_SIGNING_SECRET`。根目录是仅服务账号可读写的持久目录，公开 URL 必须指向同一业务服务。两套配置互斥；未配置时仍保留成果记录读取，但上传返回 `unsupported-capability`。前置代理不得对本地适配器的上传路径套用普通 JSON 请求的 body 上限。

## migration 私有配置

migration 文件只能包含 `PROJECT_ASSISTANT_MIGRATION_DATABASE_URL`。服务启动不读取该变量，迁移入口没有 runtime URL 回退。角色拥有业务 schema 和迁移权限，凭据不得进入长期进程。

## 桌面配置边界

桌面使用独立自有 Auth 客户端及业务 API 配置。`PROJECT_ASSISTANT_REALTIME_URL` 是桌面订阅 URL，不能拿服务端 publish URL 或 service role key 代替。所有服务端机密、migration URL、模型密钥均不进入 renderer。

## 限额与监控缺口

已有输入、背景、正文与提取输出 token 上限、模型超时和生成租约。最终生成 usage 尚不包含背景提取用量，提高提取上限会增加潜在费用。账号累计用量、请求速率、费用封顶及完整错误监控尚不由本轮实现。预算配置通过不等于账户配额验收。日志只记录固定事件和允许的元数据，不输出正文、密码、JWT、模型密钥或连接串。

## 官方记忆链路配置

生成服务仅使用 `PROJECT_ASSISTANT_TENCENT_*` 连接原版 TencentDB-Agent-Memory。默认 Compose 包含官方 Core/Hub/Proxy；镜像、私有配置和原版 Proxy 标准头见 [部署说明](official-memory/README.md)。旧 `PROJECT_ASSISTANT_MEMORY_*` 变量须移除。Core gateway key 留空且只监听私有容器网络；正常用户的官方 user key 在 PostgreSQL 加密保存。初始化管理员后将管理员 key 和稳定加密 seed 注入业务服务。

migration 020 创建标准身份映射并停止旧同步触发器。仅维护 Auth/数据库时使用 `compose.infrastructure.yaml`。

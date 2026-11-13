# 业务服务发布配置清单

清单对应现有 `config.ts`、`backend-runtime-configuration.ts` 与各 adapter 的生产解析器。值由部署负责人注入，不提交真实 `.env`。离线预检使用同一解析器，仅输出预算及迁移摘要。

## 发行与基础设施

| 项目           | 记录与约束                                                                                    |
| -------------- | --------------------------------------------------------------------------------------------- |
| 发行目录       | 完整 Git SHA、cloud lockfile SHA-256、Node 24 实测版本、pnpm 10.34.6、contract 及服务构建产物 |
| 基础服务       | 复用现有 Compose 固定 digest，保留卷；记录现场 digest，不更新或重建                           |
| 模型           | 显式固定 `PROJECT_ASSISTANT_MODEL`；GLM 已验证的是 `glm-5.3`，真实完整业务仍需验收            |
| 运行与迁移角色 | 同一数据库，不同角色；runtime 权限由服务启动检查，离线预检只核对 URL 与角色分离               |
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
| `PROJECT_ASSISTANT_MODEL_TIMEOUT_MS`             | 默认 120000，1–300000                                                                        |
| `PROJECT_ASSISTANT_EXTRACTION_OUTPUT_TOKENS`     | 默认 4000，整数 1–8000；聊天背景提取的独立输出上限，不受正文 output 配置替代                 |
| `PROJECT_ASSISTANT_INPUT_TOKENS`                 | 默认 24000，1–200000                                                                         |
| `PROJECT_ASSISTANT_CONTEXT_TOKENS`               | 默认 12000，1–200000，且不超过 input                                                         |
| `PROJECT_ASSISTANT_OUTPUT_TOKENS`                | 默认 8000，1–8000                                                                            |
| `PROJECT_ASSISTANT_GENERATION_LEASE_MS`          | 默认 30000，100–300000                                                                       |
| `PROJECT_ASSISTANT_MEMORY_URL`                   | HTTPS 根 URL，或 loopback HTTP 根 URL；无凭据、query、fragment                               |
| `PROJECT_ASSISTANT_MEMORY_API_KEY`               | 机密；不含空白，1–4096 字符                                                                  |
| `PROJECT_ASSISTANT_MEMORY_SERVICE_ID`            | 必填，1–200 字符，adapter 字符约束                                                           |
| `PROJECT_ASSISTANT_MEMORY_RECALL_MODE`           | 默认 `semantic`；还须显式配置验证协议；`keyword` 只能证明关键词传输                           |
| `PROJECT_ASSISTANT_MEMORY_SEMANTIC_PROTOCOL`     | 可选，仅接受 `orca-semantic-v1`；须连接对应的验证扩展，每次操作仍校验实际向量证明              |
| `PROJECT_ASSISTANT_MEMORY_TIMEOUT_MS`            | 默认 10000，1–60000                                                                          |
| `PROJECT_ASSISTANT_REALTIME_PUBLISH_URL`         | 必填发布 URL；HTTPS，或显式启用内网 HTTP；无凭据、query、fragment                            |
| `PROJECT_ASSISTANT_REALTIME_SERVICE_ROLE_KEY`    | 机密；仅服务端，1–8192 字符                                                                  |
| `PROJECT_ASSISTANT_REALTIME_TENANT_HOST`         | 可选 tenant Host，最多 253 字符                                                              |
| `PROJECT_ASSISTANT_REALTIME_ALLOW_INSECURE_HTTP` | 默认 `false`；现有开发内网可显式 `true`，不代表公开 HTTP 获准                                |

## migration 私有配置

migration 文件只能包含 `PROJECT_ASSISTANT_MIGRATION_DATABASE_URL`。服务启动不读取该变量，迁移入口没有 runtime URL 回退。角色拥有业务 schema 和迁移权限，凭据不得进入长期进程。

## 桌面配置边界

桌面使用独立自有 Auth 客户端及业务 API 配置。`PROJECT_ASSISTANT_REALTIME_URL` 是桌面订阅 URL，不能拿服务端 publish URL 或 service role key 代替。所有服务端机密、migration URL、模型密钥均不进入 renderer。

## 限额与监控缺口

已有输入、背景、正文与提取输出 token 上限、模型超时和生成租约。最终生成 usage 尚不包含背景提取用量，提高提取上限会增加潜在费用。账号累计用量、请求速率、费用封顶及完整错误监控尚不由本轮实现。预算配置通过不等于账户配额验收。日志只记录固定事件和允许的元数据，不输出正文、密码、JWT、模型密钥或连接串。

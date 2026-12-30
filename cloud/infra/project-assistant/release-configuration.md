# 业务服务发布配置清单

清单对应现有 `config.ts`、`backend-runtime-configuration.ts` 与各 adapter 的生产解析器。值由部署负责人注入，不提交真实 `.env`。离线预检使用同一解析器，仅输出预算及迁移摘要。

## 发行与基础设施

| 项目           | 记录与约束                                                                                    |
| -------------- | --------------------------------------------------------------------------------------------- |
| 发行目录       | 完整 Git SHA、cloud lockfile SHA-256、CI 对应的 Node 实测版本、`cloud/package.json` 锁定的 pnpm 版本、contract 及服务构建产物 |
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
| `PROJECT_ASSISTANT_WORK_ACTIVITY`                | 默认 `off`。可设为逗号分隔的内部账号 subject UUID，或 `all`。详见 [A2 灰度步骤](../../docs/jiesheng-work-a2-release.md) |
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

## 个人连接器

先执行迁移至 049 和 `grant:runtime`，再更新服务和客户端。已登录用户在工作区云端助手右上角打开「连接器 → 个人」，手机上为插头图标。个人连接按身份服务和用户 ID 保存，每个服务可绑定一个账号，跨设备和工作区复用。其他成员、普通房间和后台任务没有调用权限。

- 服务端配置 `PROJECT_ASSISTANT_SECRET_KEY`，沿用云端凭据存储的 64 位十六进制密钥。多实例共用同一密钥，备份时与数据库分开保管。未配置时个人连接器不可用。禁止将密钥、授权码或令牌写进客户端配置或请求日志。
- 邮箱需要允许服务器通过 TLS 访问 `imap.qq.com`、`imap.163.com` 和 `imap.126.com` 的 993 端口。用户在网页版开启 IMAP 后用授权码连接。只读收件箱最近 100 封邮件的主题、发件人和时间，按关键词返回最多 10 条。
- Google 可选。按 [Google Workspace MCP 配置指南](https://developers.google.com/workspace/guides/configure-mcp-servers) 为多人应用创建 Web OAuth 客户端，勾选 “Use this client for an AI-powered agent”，启用相应 API 和 MCP 服务。在运行环境同时设置 `PROJECT_ASSISTANT_GOOGLE_CLIENT_ID`、`PROJECT_ASSISTANT_GOOGLE_CLIENT_SECRET`、`PROJECT_ASSISTANT_GOOGLE_REDIRECT_URI`。最后一项须与 Google 登记值一致，例如 `https://agent.example.com/v1/project-assistant/connectors/google/callback`。代理应转发该 GET 路径并关闭含查询参数的日志和缓存。
- Google 请求 `openid`、`email` 和只读范围 `gmail.readonly`、`calendar.events.readonly`、`drive.readonly`。只显示已授予的服务。允许业务服务器访问 Google OAuth、令牌验证和对应的 Google Workspace MCP 端点。用户授权后，回到原页面输入浏览器中显示的一次性确认码，3 分钟内有效。支持 Gmail 会话摘要、未来 7 天日程、近期文件和文件搜索。

查询不写入对话、项目记忆或 Pi 存储。启用模型时，用户填写问题并提交会触发一次新查询，将问题和最多 10 条结果发往已配置的模型服务。授权码和刷新令牌不会发给模型。仅查询不调用模型。断开会清除业务服务器中保存的连接，其他设备已打开的页面可能仍显示先前的结果。若要撤销服务商侧的授权，请到相应账号安全设置移除应用或授权码。

### 钉钉、企业微信和飞书个人日程

三种连接都只查未来 7 天的日程标题、开始时间和地点。用户可按关键词筛选，每次最多返回 10 条。日程内容和联系人信息不写入共享记录。

| 服务 | 个人授权配置 |
| --- | --- |
| 钉钉 | 在[钉钉开放平台](https://open.dingtalk.com/)配置网页登录、读取当前用户基本信息及查询日程权限。服务端设置 `PROJECT_ASSISTANT_DINGTALK_CLIENT_ID`、`PROJECT_ASSISTANT_DINGTALK_CLIENT_SECRET`、`PROJECT_ASSISTANT_DINGTALK_REDIRECT_URI`，回调路径为 `/v1/project-assistant/connectors/dingtalk/callback`。首次请求查询主日历的前 100 条事件。 |
| 飞书 | 为应用启用 [`calendar:calendar.event:read`](https://github.com/larksuite/cli/blob/main/shortcuts/calendar/calendar_agenda.go) 与 [`offline_access`](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/refresh-user-access-token-v3) 并发布。服务端设置 `PROJECT_ASSISTANT_FEISHU_CLIENT_ID`、`PROJECT_ASSISTANT_FEISHU_CLIENT_SECRET`、`PROJECT_ASSISTANT_FEISHU_REDIRECT_URI`，回调路径为 `/v1/project-assistant/connectors/feishu/callback`。 |
| 企业微信 | 在个人面板填写有本人日程权限的智能机器人 Bot ID 和 Secret。云端按[企业微信官方 CLI 的鉴权协议](https://github.com/WecomTeam/wecom-cli/blob/main/crates/wecom-cli/src/auth/bootstrap.rs)获取令牌，通过[日程列表接口](https://github.com/WecomTeam/wecom-cli/blob/main/skills/wecomcli-calendar/references/calendar-agenda.md)查询，使用北京时间。无需在客户端安装 CLI。 |

钉钉和飞书可独立启用，每家的三个变量须一起配置。回调 URI 使用完整的公开 HTTPS 地址，并与平台登记值一致。反向代理转发 GET 并关闭查询参数日志和缓存。用户从浏览器授权后，在原面板输入 3 分钟内有效的一次性确认码。首次读取成功才保存连接。授权失效时先断开，再重新连接。

## 工作区连接器

所有者在「连接器 → 工作区」选择服务，使用单独的企业应用开通指定部门的姓名查询。配置前确认工作区现有成员和未来成员均可查看这些姓名。每个工作区每家服务只能绑定一个部门，建议给应用仅授予这个部门的只读权限。服务端沿用 `PROJECT_ASSISTANT_SECRET_KEY`，凭据按身份服务、工作区、服务和连接版本加密隔离。无需启用个人日程授权。

| 服务 | 所有者在面板填写 | 权限和可见范围 |
| --- | --- | --- |
| 钉钉 | Client ID、Client Secret、数字部门 ID | 企业内部应用可调用 `topapi/user/listsimple` 获取部门用户基础信息。 |
| 企业微信 | Corp ID、自建应用 Secret、数字部门 ID | 配置企业可信 IP，允许 `user/simplelist` 读取指定部门成员姓名，关闭子部门查询。 |
| 飞书 | App ID、App Secret、部门 ID 或以 `od-` 开头的开放部门 ID | 应用身份须有[获取部门直属用户列表](https://open.feishu.cn/document/server-docs/contact-v3/user/find_by_department)及姓名字段权限。 |

服务器仅连接预设官方域名。关闭出站代理的完整 URL 日志，部分平台将应用密钥或访问令牌放在查询参数中。查询仅筛选指定部门的前 100 位成员，最多返回 10 个姓名。电话、邮箱和人员 ID 不进入查询结果。工作区成员不能修改凭据、切换部门或断开连接。所有者断开后，旧连接标识失效，个人授权不受影响。若要更换部门或应用，先断开旧连接。归档工作区停止共享查询，所有者仍可断开连接。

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

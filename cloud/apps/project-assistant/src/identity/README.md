# 自有 Auth 鉴权边界

本模块只信任部署配置指定的 Supabase Auth；不使用 Orca Cloud、relay 或桌面 profile 身份。注册、邮箱确认、密码找回、刷新与退出仍由 Supabase 提供。本服务不保存密码或刷新令牌。

## 接入

```ts
const verifier = createSupabaseIdentityVerifier(loadIdentityConfig(process.env))
const routes = new Hono<AuthEnvironment>()
routes.use('*', createAuthBoundary({ verifier }))
routes.post('/projects', (c) => createProject(c.get('identity'), c.req))
```

这是注册示意，`createProject` 由领域任务提供。`createAuthBoundary` 来自 `../http/auth-boundary.ts`；鉴权模块不会自动注册业务路由。公共健康与能力路由保留在边界之外。领域操作接收 `Identity`，不能用请求正文、请求头中的用户 ID 或邮箱替代它；项目成员、归档和跨项目检查仍由 P02/P05 等执行。

| 服务端变量                          | 内容                                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------------- |
| `PROJECT_ASSISTANT_AUTH_ISSUER`     | 必须与已部署 `GOTRUE_JWT_ISSUER` 完全相同；开发环境为 `http://localhost:18900/auth/v1` |
| `PROJECT_ASSISTANT_AUTH_AUDIENCE`   | 必须为 `authenticated`                                                                 |
| `PROJECT_ASSISTANT_AUTH_JWT_SECRET` | 自有 Auth 的 HS256 签名密钥，至少 32 字符；只能通过受控服务端环境注入                  |

当前部署实际使用 HS256，因此固定允许该算法，复用已锁定的 `jose` 6.2.12；没有复用 relay verifier，因为其 ES256、issuer、audience 和 `host-control` 语义均不同。未来更换签名算法必须显式迁移配置和验证实现，不从来访 token 的 URL 或算法动态选择信任来源。密钥不能进入 main/preload/renderer、源码、日志或异常消息。[Supabase 的 JWT 说明](https://supabase.com/docs/guides/auth/jwts)解释了共享密钥的服务端信任边界；本地验证是本次自部署拓扑的明确选择。

仅接受 Bearer header。验证签名、精确 issuer/受众、JWT 类型、有效期、签发时间、UUID `sub` 和 `session_id`、`role=authenticated`、`is_anonymous=false`；拒绝其他用途、anon 与 service-role token。可变 user metadata 不参与身份构造。无效凭据统一返回 401 / `unauthenticated`，不返回库异常或 token；受保护响应禁止缓存。

## 退出和撤权的边界

本实现只做本地 JWT 验签，不查询或缓存 Supabase session 撤销状态。退出撤销 refresh token，但已经签发的 access token 在 `exp` 前仍可通过本边界；当前开发部署有效期一小时。这遵循 [Supabase 会话失效契约](https://supabase.com/docs/guides/auth/sessions)，不是即时全局登出。

P10 必须退出时清理凭据、终止订阅、增加会话代次并丢弃迟到响应。业务成员撤销仍需每次业务读取/提交检查，P12 补读必须重新鉴权。若产品以后要求登出立即使旧 JWT 失效，需要增加服务端 session 撤销检查及相应失联语义，不能仅修改客户端文案。

## 真实 Auth 验证

先在 cloud workspace 运行服务 `build`，再从服务包执行 `node scripts/real-auth.mjs`。除上述三个变量，还需：

- `PROJECT_ASSISTANT_AUTH_URL`：可访问的 Auth 根地址，开发为 `http://localhost:18900/auth/v1`。
- `PROJECT_ASSISTANT_AUTH_ANON_KEY`：自有 Auth 的公开客户端 key。
- `PROJECT_ASSISTANT_AUTH_SERVICE_ROLE_KEY`：仅测试清理所建用户使用，不提供给业务鉴权。
- `PROJECT_ASSISTANT_AUTH_MAILPIT_URL`：开发收件箱地址，开发为 `http://localhost:18903`。

设置 `ORCA_BACKGROUND_LAUNCH=1`。密钥从服务器受控 `.env` 在内存中读取并传给子进程环境，不写入命令参数或普通文件。缺配置会输出 `not-executed` 并退出 1。

runner 创建带 `p01-<random UUID>` 邮箱的独立用户，通过 Mailpit 邮件确认后登录；启动临时 loopback Hono listener 验证真实 token 和伪造身份正文，测试 refresh、错误用途/篡改/过期凭据、密码找回与新旧密码登录、退出后的刷新失效及 access JWT 保留。结束只删除该用户和读取过的该用户邮件，关闭临时 listener；输出仅状态、固定步骤名与非敏感结果。

它证明 A01/A13 的身份部分，不能替代 P02 项目授权或 P10 桌面完整链路。


## Workspace memory account checks

When `PROJECT_ASSISTANT_AUTH_DIRECTORY_URL` and `PROJECT_ASSISTANT_AUTH_DIRECTORY_API_KEY` are configured, the verifier also checks the trusted Auth account on every request. Banned, deleted and missing accounts cannot use an otherwise valid access JWT. Directory errors deny access. The organization worker uses the same directory for profile and inactive-state synchronization. The read-only MemoryPanel gateway repeats the account check before releasing responses.

This optional account check does not turn logout into membership revocation. Logout keeps its existing refresh-token and access-token semantics for an active account. The directory credential stays on the server; it is never returned with a panel login credential.

Project owners can add an existing account to a room or plan by its complete verified email address when the directory is configured. The service checks the active account and grants access to its stable subject ID. Account ID sharing also works with a standalone project service. Role pickers use directory names for current room members. Owners can see verified emails to distinguish members with the same name.

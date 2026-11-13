# 项目助手桌面客户端

当前源码客户端的启动命令、保留数据的开发环境和手动操作路径见[客户端验证指南](../../../cloud/infra/project-assistant/client-validation.md)。下文部分“未验证”描述为模块交付时的记录；后续实际运行以客户端验证证据为准。

本目录为独立 Supabase Auth/业务服务提供 main 客户端，不读取或修改 Orca Cloud profile 会话。公共 renderer 接口来自 `@orca-cloud/project-assistant-contract`。P10 交付模块与工厂；全局启动、preload 聚合、协议入口由集成负责人接线，P11 提供界面。

## 接线

1. 从主进程可信配置构造 `ProjectAssistantClientConfig`，调用 `parseClientConfig`。字段为 `apiUrl`、`authUrl`、`anonKey`、`callbackUrl`，可选 `allowDevelopmentLoopback` 与 `timeoutMs`。生产服务必须 HTTPS；开发 HTTP 只允许明确开启的 localhost、127.0.0.1 或 ::1，禁止 URL 凭据、query/hash 和重定向。
2. 在 Electron ready 后调用 `createProjectAssistantCredentialStore({userDataPath, serviceKey: config.serviceKey})`。它复用 guardedSafeStorage、durable secure-file 写入；独立存储在 `userData/project-assistant/<service hash>/`，不会访问 profile 凭据。没有 OS 加密时拒绝写入，不落明文。
3. 创建全主进程唯一的 `createProjectAssistantClient({config, credentialStore})`，返回 `bridge`、`acceptAuthCallback(url)`、`dispose()`。所有窗口共享这一个会话/刷新协调者。
4. `registerProjectAssistantIpc({ipcMain, client, authorizeSender})` 注册专用通道。发送者必须通过现有可信 renderer 判断，适配器还检查 mainFrame；窗口销毁、导航、退出时清理订阅。返回的函数移除注册及订阅，退出应用时还需 `client.dispose()`。没有配置时传 `client:null`，领域/身份调用明确返回 unsupported-capability，不阻止原 Orca 启动。
5. preload 调用 `createProjectAssistantBridge(ipcRenderer)`，聚合为 `api.projectAssistant`；`PreloadApi` 对应类型为 `ProjectAssistantBridge`。main 的 `acceptAuthCallback` 不经过 renderer IPC，OS URL/argv 入口只能转交配置白名单匹配的 URL。

## 身份、凭据与回调

公共 session 只含 signed-in/out、subject 和邮箱。access/refresh token、服务配置及 PKCE verifier 仅在 main。签名鉴权由 P01 服务端承担，不把客户端 token 解析当作权限证明。

注册/找回发送 SHA-256 PKCE challenge。待验证 verifier/state 加密存入独立文件，十分钟有效；重启后可恢复，一次性消费发生在 code exchange 前。只接受精确协议、主机、路径和 state，拒绝 fragment、重复参数、其他参数和重放。登录、退出使旧流程失效。这遵循 [Supabase PKCE 流程](https://supabase.com/docs/guides/auth/sessions/pkce-flow)；`s256` 与服务器请求形式参考其 [官方 auth-js 实现](https://github.com/supabase/auth-js/blob/master/src/lib/helpers.ts)。部署还必须配置[允许的回调 URL](https://supabase.com/docs/guides/auth/redirect-urls)，本任务未改变服务器白名单。

刷新提前一分钟触发，并发请求共享一次 refresh。刷新失败时清除本地会话，要求重新登录；不会重复使用可能已经轮换的 refresh token。退出先清理本地会话并中止旧请求，再通知服务器；远端失败返回错误，但本地仍保持退出。已有 access JWT 的服务端有效期仍按 P01 的 exp 语义。

所有 HTTP/SSE 请求绑定会话代次和 AbortSignal；旧登录、退出、读取和刷新响应不能覆盖新账号。preload 也在退出事件后丢弃尚未交付的旧领域响应。配置或凭据解析错误不会把原始异常、令牌或密码返回 renderer。

## HTTP/SSE

领域动作使用 `POST /v1/project-assistant/operations/:operation`；输入/输出分别通过该 OperationSchemas 校验。JSON 读取复用有界 response-body 实现。字段、任意 URL、文件路径或身份不能穿透操作 schema。

turn 订阅使用 `GET /v1/project-assistant/turns/:turnId/events` 与 `Last-Event-ID`。检查协议、turn、event ID 与安全序号，去重，缺号返回 cursor-expired，传递完整累计文本；只重连补读，不重发生成动作。连续三次重试无法恢复后返回可重试错误。成功建立 SSE 后不再套用普通请求超时，但连续 30 秒没有数据会关闭该读取，按原游标重新连接；这只表示连接需恢复，不判定服务端生成已结束。JSON 请求仍限制完整响应读取时间；账号切换与 unsubscribe 会关闭连接。loopback HTTP/SSE 测试验证游标与静默连接清理，真实客户端断网记录见 [P14](../../../cloud/docs/project-assistant-evidence/P14-client-network.md)。

订阅前通过既有 `getTurn` 查询当前 attempt。补读经过旧 attempt 时仍推进连续游标，但不把旧检查点或终态交给 IPC/renderer；只有当前 attempt 的终态关闭订阅。这样停止后重试和重开应用不会被历史取消事件提前截断，不需要修改远端协议。

P12 的 watchProject 使用私有 Realtime 提醒并从业务 API 鉴权补读，周期补读恢复遗漏通知；账号切换和退出中止旧订阅。桌面 IPC/preload 复用 turn 的发送者校验、订阅限额和所有权清理；turn 终态或订阅错误自动移除 preload 监听器。未配置 Realtime URL 时明确返回 unsupported-capability。所有 IPC 通道和 envelope 定义在 `src/shared/project-assistant-ipc.ts`；操作名白名单、主进程边界校验、WebContents 所有权和订阅数量限制都在 main。

## 验证

```sh
ORCA_BACKGROUND_LAUNCH=1 pnpm tc:node
ORCA_BACKGROUND_LAUNCH=1 pnpm exec vitest run --config config/vitest.config.ts src/main/project-assistant
ORCA_BACKGROUND_LAUNCH=1 pnpm run check:code-quality:changed
```

真实 Auth 测试须显式设置 `ORCA_REAL_PROJECT_ASSISTANT_AUTH_TEST=1`、`PROJECT_ASSISTANT_AUTH_URL`、`PROJECT_ASSISTANT_AUTH_ANON_KEY`、`PROJECT_ASSISTANT_AUTH_SERVICE_ROLE_KEY`，仅运行 `project-assistant-real-auth.test.ts`。service-role 只供测试建立/清理随机 P10 用户，不属于产品客户端配置。默认测试明确 skip 该用例，不代表真实验证通过。真实结果及未执行项见 `cloud/docs/project-assistant-evidence/P10.md`。

## 桌面全局接线

主进程在 profile 初始化后注册单例客户端，preload 暴露 `window.api.projectAssistant`。主进程只接受可信主窗口的 main frame；窗口导航/销毁时清理其订阅。未配置或配置无效时仍注册相同 IPC，返回 `unsupported-capability`，不阻止既有 Orca 启动。

配置来自主进程受控环境，不由 renderer 提供：

| 变量                                           | 用途                                                                                                        |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `PROJECT_ASSISTANT_API_URL`                    | 业务服务根地址；开发隧道示例为 `http://127.0.0.1:4319`                                                      |
| `PROJECT_ASSISTANT_AUTH_URL`                   | 自有 Auth 根地址；开发为 `http://localhost:18900/auth/v1`                                                   |
| `PROJECT_ASSISTANT_AUTH_ANON_KEY`              | 自有 Auth 的公开客户端 key；不要使用 service-role 或 JWT 签名密钥                                           |
| `PROJECT_ASSISTANT_AUTH_CALLBACK_URL`          | 精确回调地址，例如 `orca://project-assistant/auth-callback`；不能含 query/hash                              |
| `PROJECT_ASSISTANT_REALTIME_URL`               | 可选私有通知根地址；必须与 Auth 同源，例如 `http://localhost:18900/realtime/v1`，开发 HTTP 同样要求显式启用 |
| `PROJECT_ASSISTANT_ALLOW_DEVELOPMENT_LOOPBACK` | 显式设为 `1` 才允许 literal loopback 的开发 HTTP，默认 `0`                                                  |
| `PROJECT_ASSISTANT_CLIENT_TIMEOUT_MS`          | 请求超时，默认 30000 毫秒，仍受客户端配置校验                                                               |

前四项必须完整配置。macOS `open-url` 与 Windows/Linux 启动/第二实例 argv 复用同一精确回调匹配，冷启动先暂存回调，初始化后交给客户端验证加密存储的一次性 PKCE 状态；不额外激活窗口。启动诊断会脱敏含认证参数的 URL。

当前 Auth 服务器的 Orca 回调白名单尚未配置，未完成真实 OS 回调验证；不能因工厂与 IPC 测试通过就声称邮件确认或找回密码的桌面回跳已接通。P11 接界面，P13 统一处理部署配置，P14 验证实际用户流程。

沙箱 preload 使用 Web Crypto，构建将公共 contract 内联到 main/preload，不能新增沙箱不支持的 Node built-in 或把 contract 留作运行时 require。当前已验证真实构建产物，未启动隐藏 Electron。

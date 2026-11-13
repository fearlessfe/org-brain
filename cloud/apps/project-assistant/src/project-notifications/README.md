# 项目私有通知

业务事务调用 `recordProjectChange({ client, projectId, kind }): Promise<void>`；调用者必须已经在同一事务检查身份/成员权限。函数遵循项目先锁的顺序，分配连续项目序号并写入待发布日志。不要在业务 COMMIT 后再调用，否则不能保证变更与补读记录同时存在。

`createProjectNotifications({ pool }).read({ identity, input })` 接收 `WatchProjectSchema`，每次重新检查成员权限，返回 `ProjectChangePageSchema`。每页最多 100 条；游标超出当前历史或历史缺号返回 `cursor-expired`。当前不清理通知历史，后续保留策略必须显式处理游标过期。

`createRealtimeNotificationRoutes({ notifications, authBoundary })` 注册：

```text
POST /v1/project-assistant/projects/:projectId/changes
Authorization: Bearer <用户 access JWT>
Body: { "after": 0 }
Response: { "items": [ProjectChange], "hasMore": false }
```

正文严格拒绝未知字段，身份只取 P01 middleware。通知只含 projectId/sequence/kind；项目正文、消息、背景和方案都通过各自业务 API 再鉴权读取。

## 独立发布器

`createRealtimePublisher({ pool, config, request? })` 返回 `flush({ signal, limit? })` 和 `run({ signal, intervalMs? })`。`run` 默认每秒扫描已提交待办；`flush` 默认最多 100 条。每条在独立事务中以 `FOR UPDATE SKIP LOCKED` 领取，HTTP 最多五秒，成功才标记 published_at。响应丢失或数据库提交失败可重复投递同一个序号，客户端以持久化补读去重。失败保留待办，不撤销已提交业务。

配置仅由可信主进程/服务配置注入，不能来自 renderer 或业务请求：

| 字段 | 配置建议 | 约束 |
| --- | --- | --- |
| publishUrl | PROJECT_ASSISTANT_REALTIME_PUBLISH_URL | 完整 Realtime `/api/broadcast` URL，默认 HTTPS，拒绝重定向、userinfo、query、fragment |
| serviceRoleKey | PROJECT_ASSISTANT_REALTIME_SERVICE_ROLE_KEY | 只在服务端，不能进入桌面 |
| tenantHost | PROJECT_ASSISTANT_REALTIME_TENANT_HOST | 可选固定租户 Host；当前自部署网关使用 `realtime-dev` |
| allowInsecureHttp | 受控内网部署显式配置 | 默认 false；仅在部署明确需要内网 HTTP 时开启 |

当前 Nginx `/realtime/v1/` 全部代理 `/socket/`，不能把公开 WS URL 直接当 REST 发布地址。业务服务可直连 Docker 内网 `http://realtime:4000/api/broadcast`，显式启用内网 HTTP 并设置 tenantHost。默认发布传输使用 Node HTTP/HTTPS，保留实际租户 Host；Node 24 的 fetch 会丢弃该头，直连时可能收到 Tenant not found。传输不跟随重定向，保留五秒期限、取消和默认 TLS 验证。真实开发实例的验证进度见 [客户端记录](../../../../docs/project-assistant-evidence/P14-client.md)，没有修改共享网关。

同进程停止时 abort `run` 的 signal，再等待其 Promise 结束；不吞掉尚未关闭的数据库连接。P13 负责全局启动、配置、监控和健康报告。

## 数据库和私有策略

1. 正式业务迁移 `004-project-notifications.sql` 创建计数器和通知日志。集成负责人注册序号与 SHA-256，并为非 owner runtime 授予这两张表的 SELECT/INSERT/UPDATE；不要授予 DELETE/DDL 或修改既有 001。
2. 另以能够管理 `realtime.messages` policies 的部署角色执行 `src/postgres/realtime/project-notifications-policy.sql`，不能用普通业务 runtime。该文件不在普通迁移注册表中，也不在现有 build 的 SQL 复制目录中，部署必须单独携带。目标必须已存在 Supabase 的 auth/realtime schema，且 realtime.messages 已启用 RLS，否则明确失败。
3. 策略只允许 active 项目成员读取对应 `project-assistant:project:<UUID>` broadcast。受限的 SECURITY DEFINER 函数只返回成员资格，固定空 search_path；不给用户业务表读取权限。
4. RESTRICTIVE policies 保护本命名空间，防止已有宽泛 permissive policy 绕过成员范围；authenticated 和 anon 都不能向本命名空间发布，anon 不能读取。其他命名空间保持原策略。

[Supabase 授权文档](https://supabase.com/docs/guides/realtime/authorization)说明权限在加入频道或更新 JWT 时计算并缓存，移除成员不能立即终止旧 WS。这里的广播仅为非正文提醒；客户端收到提醒后先走重新鉴权补读，且每 15 秒主动补读一次。旧连接仍可能在 JWT 到期前收到元数据，不能宣称服务端立即断开。退出使本地订阅立刻中止；已有 access JWT 的服务器有效期仍沿用 P01 契约。

## 桌面接入

P10 `ProjectAssistantClientConfig` 新增可选 `realtimeUrl`：HTTPS 基地址，例如 `https://<identity-origin>/realtime/v1`；必须与 authUrl 同源。开发 loopback HTTP 仍需原有显式开关。main 使用既有 ws，以 [Realtime v1 JSON 协议](https://supabase.com/docs/guides/realtime/protocol)加入 private 频道，用户 token 只在 main 的 join/access_token 帧内发送；无新依赖。

`watchProject` 保持既有 bridge 签名。通知只唤醒补读，不直接转发给 renderer；完整验证一页的 projectId 和连续序号后才前移游标。重复/乱序提醒不复制事件；网络重连从最近序号补读；轮换 token 会刷新频道凭据；退出/账号切换中止旧 WS、HTTP 和迟到响应。未配置 realtimeUrl 明确返回 unsupported，不伪造实时能力。

集成负责人需要接入 startup 的可选 URL、全局通知路由、publisher 生命周期以及 P02/P05/P06 同事务 recorder，并将 `realtime-subscription.test.ts` 登记到 Node runtime 网络测试列表。

## 验证边界

真实 PostgreSQL 测试复用 P02 的独立测试数据库工厂，创建随机角色/数据库并清理。RLS 测试在该隔离库创建最小 auth.uid/realtime.topic/messages fixture，执行本策略 SQL（只把 authenticated/anon 角色名替换成随机测试角色）；证明 SQL 权限行为，不证明 Supabase Realtime 的实际 join、缓存或发布行为。

桌面单元测试使用 loopback HTTP/WebSocket 服务器覆盖协议与会话行为；它不是 Supabase Realtime 实例。另已在独立真实开发实例验证私有加入、发布、拒绝非成员及撤权后的业务读取，并用两个隐藏 Electron 客户端验证自动同步和退出清除，见[验证记录](../../../../docs/project-assistant-evidence/P14-client-realtime.md)。Windows/Linux、完整 Electron 断线恢复与撤权展示仍待验收，不能据此称 A20 全部通过。

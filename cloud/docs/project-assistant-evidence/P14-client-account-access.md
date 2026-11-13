# P14：客户端账号恢复与撤权

日期：2026-11-13（Asia/Shanghai）。实际隐藏 Electron + 自有开发 Auth/Mailpit + 业务 PostgreSQL/Realtime。测试保持 `ORCA_BACKGROUND_LAUNCH=1`，通过 Playwright CDP 操作，不使用 computer-use。

## 邮件确认和找回密码

原来的真实账号检查使用验证 token 调用 API 后再密码登录，没有覆盖邮件原始链接。新增 `project-assistant-real-account.spec.ts` 从客户端注册开始，读取测试收件箱的实际链接、按原地址发起 HTTP 验证，并把服务端返回的回调交给真实 Electron `open-url` 处理入口。

发现并修复两项部署配置问题：

- `ADDITIONAL_REDIRECT_URLS` 只有站点首页，客户端地址与随机 state 被丢弃。新增 `orca://project-assistant/auth-callback[?]state=*`，保留原站点白名单。
- 邮件 URL 使用 `/verify`，而开发网关的公开 Auth 路径是 `/auth/v1/verify`。修正四种邮件路径及新环境初始化默认值；不再通过测试改写邮件地址掩盖错误。

配置遵循 [Supabase 回调白名单规则](https://supabase.com/docs/guides/auth/redirect-urls)。`[?]` 限定字面问号，动态部分限于 state；主进程继续精确校验路径、state、重复/额外参数、有效期和单次 PKCE verifier。

只重建专用项目助手 Auth 容器并重新加载其网关。数据库、JWT 密钥和用户记录保留；其他基础服务没有重建。服务器配置备份：`/home/ubuntu/orca-project-assistant-infra/.env.before-desktop-callback-20261112T195306Z`，权限 0600。对应 `initialize.py` 已同步；旧 `.env` 仍不会被初始化脚本覆盖。

修复后的真实客户端流程通过（18.7 秒）：

1. 新建合成测试账号，收到真实开发邮件。
2. 通过邮件原始 HTTP 链接取得含 code/state 的回调。
3. 重启 Electron 后，伪造 state 被拒绝，正确回调完成登录，证明待验证 PKCE 状态跨重启保留。
4. 创建项目、退出，再次使用原回调被拒绝。
5. 从“忘记密码”发起真实 recovery 邮件，经过真实回调处理后，在客户端修改密码。
6. 旧密码被拒绝，新密码成功登录并可见原项目。

成功证据：`.audit/project-assistant-client-private/runs/2855c9d9fed643bc80b44e4bcfa23b81/`，含 `account-flow.json`、密码更新截图和运行日志。回调结果依次为 error / ok / error / ok。证据 JSON 不记录密码、验证链接或令牌，已查看实际截图。

初次测试 `78768e760cfd4292b84471a39c71621f` 因错误地只接受 302 而失败，实际服务使用合法的 303；修正后 `402040d1d2a0438695fec3279f2593e6` 揭示回调白名单问题。失败日志/截图保留，不能将最后通过写成首次无失败运行。

**边界：** 回调由测试注入真实 Electron `open-url` 事件，未通过操作系统的协议分发器唤起应用。macOS E2E 使用 mock keychain；本结果不证明原生钥匙串授权、正确应用实例的系统分发、Windows/Linux 或真实外部邮箱投递。

## 撤权后的界面与恢复

客户端原先只记录订阅错误，可能继续展示已经加载的项目内容。现在通知的 not-found 会触发现有 `getContext` 权限核对；只有这一项目读取也返回 not-found，才清除该项目的背景、消息、方案、来源、快照和草稿，关闭两类订阅，并使迟到读取失效。账号和其他项目保留。仅通知接口在旧服务上不存在或临时网络失败，不是清除项目的依据。

`project-assistant-real-access.spec.ts` 用实际客户端创建独立测试项目、保存背景并留下一份草稿，再从测试进程临时撤销该项目创建者的成员状态。现有订阅补读发现拒绝后，客户端自动清除所选项目及草稿；直接 API 读取也返回 not-found，账号仍登录。测试在 `finally` 中恢复成员状态，再重新进入客户端，读到原背景，草稿未复活。

成功证据：`.audit/project-assistant-client-private/runs/85d2219308354c4ebd9f82885de3e344/`，1 项通过，28.3 秒；包含 `membership-flow.json`、撤权截图和日志。项目 `Desktop access ccb6b8fe` 已恢复 active。数据库故障注入只匹配本次项目 ID、创建者、随机项目名称和原成员状态；管理员连接仅由测试进程读取，没有新增产品内的成员管理 API。

第一次运行 `568bf5059ffc4b1e938faed0b894b1d1` 已通过撤权和拒绝读取阶段，但在恢复后的列表尚未加载时错误寻找“加载更多”，导致测试失败。补上列表就绪等待后完整流程通过；失败现场保留，成员状态已通过 finally 恢复。已查看该次实际撤权截图。

**边界：** 这验证当前已加载背景/草稿的清除和恢复权限后的读取，不代表所有生成阶段、资源、两成员协作或网络故障组合均完成真实客户端验收。其他资源与迟到响应清除另有 store 回归测试。客户端清除是展示策略；后端鉴权仍是访问边界。

## 检查结果

- 项目助手 store 和 renderer：6 文件、38 项通过，含撤权清理、迟到响应、旧通知接口兼容、离线刷新及原有界面交互。
- `pnpm tc`、Cloud typecheck、Electron e2e build 通过。
- 改动质量门禁：35 文件无新增问题；`git diff --check` 通过。
- 全量 E2E typecheck 仍有仓库其他模块既有错误；本轮账号/权限测试及 helper 没有类型错误。
- 新环境初始化实际在临时目录执行两次：默认回调与邮件路径正确，`.env` 为 0600，第二次没有改变凭据。

启动与复验命令见[客户端操作说明](../../infra/project-assistant/client-validation.md)。完整 MVP 仍有派生记忆、原生账号回调/凭据、跨平台、完整故障矩阵及 A16 用户真实项目审阅等缺口。

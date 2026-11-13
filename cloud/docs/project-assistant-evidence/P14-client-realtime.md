# 客户端真实实时通知验证

日期：2026-11-13。接续 [客户端核心流程](P14-client.md)。本次为独立开发环境，不是生产发布，也不代表 A20 或 MVP 总验收全部完成。

## 环境与数据

在既有开发主机创建独立 Compose 项目 `orca-assistant-client-realtime`，使用单独的 PostgreSQL 数据卷、Realtime、网关和业务服务。未改动原 Auth、Realtime、MemoryCore 或其他共享服务配置。Auth 仍使用已部署的自有账号服务，新网关仅转发其认证请求。所有主机映射端口均绑定 127.0.0.1，通过 SSH 使用。

业务数据来自本机客户端演示库的私有备份。恢复后逐行比较原有 21 张业务表；统一会话时区为 UTC，忽略通知 `published_at` 的正常发布变化，原记录全部保留。首次哈希比较没有统一时区而出现差异，原报告与纠正后的比较都保留。后续新增的验证项目不要求存在于旧库。备份、配置和完整比较报告在 `.audit/project-assistant-client-private/realtime/`，不进入 Git。

业务运行角色仍不拥有表、没有 superuser 或 BYPASSRLS；策略通过仓库现有 `project-notifications-policy.sql` 单独部署。实时通知只包含项目、序号和变更类别，正文仍经业务 API 重新鉴权。

业务服务由当前工作树编译产物与 pnpm production deploy 依赖组成，包含未提交改动。Node 24.22.2 镜像固定为 `node@sha256:8a32c8cf649a49915a66e81e7a609223c708d0adabf288ee3f4077d765542f85`；完整包及 lockfile 摘要保存在 `backend-manifest.json`。不能仅用 HEAD 代表这份工作树产物。

## 发现与修复

1. 复制库保留了 600 多条历史待发送通知。通过正式 `createRealtimePublisher.flush` 并行补发，最终核对待发送数为 0，没有直接修改发布标记来跳过发送。第一轮 UI 测试失败，不能据此确定唯一原因；当时还有下面的跨主机延迟和测试计时问题。
2. 业务服务放在本机、数据库在远端时，每次事务通过 SSH 多次往返，实际保存明显变慢。失败截图显示发起窗口尚在保存。测试改为先等待发起窗口的已保存版本或归档状态，再等待另一客户端更新；业务服务同时移到数据库所在开发实例。没有放宽另一客户端的八秒同步检查。
3. 共置后仍失败：第一版可读、第二版停在旧内容；数据库对应通知的 `published_at` 为空。直接调用真实 Realtime 返回 401 / Tenant not found in database。独立 Node 24 HTTP 探针证实 `fetch` 丢弃显式 Host；原来的网关补头掩盖了问题。默认发布传输改为 Node HTTP/HTTPS，实际发送租户 Host，保留取消、五秒期限、不跟随重定向和 TLS 验证。没有新增 wire 字段或改变权限策略。

## 已取得证据

- 真实私有频道：成员加入成功；真实第二账号与匿名连接被拒绝；成员客户端发布被拒绝；正式背景事务产生的实际广播只有元数据。
- 主动断开测试连接后重新加入，正式 HTTP 补读返回连续数据库序号。此项是协议探针，不冒称完整 Electron 自动断线恢复。
- 对本次探针项目撤销成员资格，正文读取、通知补读及重新加入都被拒绝；随后恢复该项目的成员资格。临时 Auth 账号已删除。
- HTTP 传输测试 3 项通过：实际 Host/正文、重定向不转发凭据、在途取消。
- 隔离临时 PostgreSQL 通知测试 7 项通过，包括事务提交前不发布、发送失败后重试、实际 Host 及权限策略。未把客户端保留的业务库用于故障注入。
- 业务包构建和类型检查通过；桌面 changed-code-quality 通过。root gate 排除 cloud，四个通知文件另做 correctness/no-unused-vars 检查与格式检查。

最终五项真实客户端复验 **全部通过，5.0 分钟**：背景历史、归档与编辑冲突 23.2 秒；聊天保存、候选采纳/拒绝与停止重试 1.5 分钟；真实双客户端自动同步及退出清除 19.3 秒；方案生成、修订、历史不可变与采纳 2.7 分钟；Electron 重启恢复 6.7 秒。未触发失败后的补救重试；停止后的显式重试为专门验证步骤。

日志为 `/tmp/orca-client-realtime-full.log`，截图目录为 `.audit/project-assistant-client-private/runs/670813a125434e5196ae89390793a068/`。已查看实时同步截图，第二客户端自动读到背景 v3，没有“实时通知未配置”提示。对应演示项目为 `Desktop realtime a2bd83f4`、`Desktop chat 75b2250f`、`Desktop controls c5ae588f verified` 和 `Desktop MVP 0b6227fc`。新实例原始业务包 SHA-256 为 `89acce7f75ab90b11767b9122cb3d25a9a992494620f51ba6d03642966fccd8f`，已核对远端文件一致。

切换前确认旧本机服务没有活动 turn，停止它后再次逐行核对 21 张表，原记录仍全部保留。已保留旧配置和启动脚本，当前 `client.json` 指向通过验证的新实例；[用户启动命令](../../infra/project-assistant/client-validation.md) 不变。

切换后的 `--check` 确认业务 API 和 Auth 均可达；四个独立容器健康，runtime 角色的 superuser/BYPASSRLS 都为 false，通知待发送数为 0。部署目录权限为 0700，运行配置为 0600，文件已确认被 Git 忽略。新增连接脚本在 SSH 子进程退出后按 5–30 秒退避重连；主动停止其自有子进程后，观测到 API 在 9.1 秒后恢复。这个单次连接脚本检查不替代 Electron 网络恢复验收。

对最终激活配置再次执行私有频道探针，成员加入、非成员/匿名拒绝、禁止客户端发布、事务后元数据广播、重新加入与连续补读、撤权拒绝均通过，临时 Auth 账号清理成功；日志为 `/tmp/orca-client-realtime-private-final.log`。

早期失败日志 `/tmp/orca-client-realtime-ui.log`、`-second.log`、`-third.log` 和 `-remote.log` 均保留；每轮截图与 trace 在独立私有运行目录。私有频道原始结果为 `/tmp/orca-client-realtime-private.log`。另有两次新建 SSH 连接被远端关闭，既有隧道的健康检查仍返回 200；后续重新握手成功，未定位这两次关闭的原因，没有据此重启远端服务或宣称网络故障已修复。

## 尚未证明

Windows/Linux 客户端、OS 账号回调、真实系统钥匙串、完整 Electron 网络中断恢复和撤权展示仍需专项验证。语义记忆依然未配置。当前实例未完成生产限额、监控、定时业务备份及整机丢失恢复验收；不能把开发容器健康或本轮恢复证明当作发布门槛已通过。

部署参考官方 [Realtime 自托管配置](https://supabase.com/docs/guides/self-hosting/realtime/config)；结论以这里记录的实际容器、HTTP、数据库与客户端运行结果为准。

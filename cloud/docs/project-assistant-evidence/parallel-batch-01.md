# P00 后第一批并行执行记录

日期：2026-11-12。P00 基线：`12d7f08fc929f2e560af51d08f63a63df9c1e172`。

## 分派与上下文

已创建 P01、P02、P03、P04、P10 五个独立 worktree/分支和执行会话。最多同时运行三个执行会话，集成负责人占用第四个槽位；P01/P02 收尾后分别启动 P04/P10。每个会话收到需求方案、任务清单、P00 契约与证据、部署材料、文件所有权和验证要求。原来被忽略的方案和部署说明已作为附件复制，不依赖新 worktree 自动包含它们。

共同约束和每项任务卡见 [分派目录](../project-assistant-dispatch/README.md)。manifest、lockfile、公共端口和全局接线由负责人串行处理。后端集成另明确交给 P01 会话独占处理，再汇总到主工作区。

## 已交付与剩余边界

| 任务 | 本轮结果 | 仍需验证或接入 |
| --- | --- | --- |
| P01 | 自有 JWT 验证、Hono 鉴权；真实 Auth 注册/刷新/找回/退出通过 | 完整真实身份到全部业务/桌面的端到端验收 |
| P02 | 项目/对话/消息、幂等、权限、正式迁移、非 owner 运行角色；独立 PostgreSQL 验证通过 | P05 活动生成 guard 和 turn 外键；生产归档暂明确返回 501 |
| P03 | [GLM-5.3 验收](P03-bigmodel.md)：9 次提取、2 次流式、2 次计数通过；服务 95 项测试通过 | 模型接入阻塞已解除；业务持久化与完整联调归 P05/P06/P08/P14 |
| P04 | 真实 MemoryCore v3 L0 传输、来源/版本校验、写入对账、删除验证通过 | embedding provider=none；语义召回及 L1/L2/L3 派生删除未验收 |
| P10 | 独立桌面凭据、刷新、HTTP/SSE、IPC/preload；真实 Auth 客户端验证通过 | OS 回调白名单与实际回调、P05 持久化 SSE、P12 通知、隐藏 Electron/跨平台验收 |

逐项证据：[P01](P01.md)、[P02](P02.md)、[P03](P03.md)、[P04](P04.md)、[P10](P10.md)、[后端集成](integration-backend.md)。不将 fixture、跳过项、L0 查询或分别通过的模块测试等同于完整 MVP 验收。

## 集成验证

- 云端整合后的 build/typecheck 通过，正式 SQL 已复制到 dist；普通测试 82 passed、17 skipped，另有 contract 6 passed。
- 17 项真实 PostgreSQL 用例已由后端集成会话在随机独立实例执行通过；同时验证 Node 24/26、正式构建入口、角色权限、重复迁移、启动不迁移及重启持久化。该次集成未重跑真实 Auth 到业务 HTTP 的整条链路。
- 桌面 `tc:node` / `tc:web` 通过；标准 `pnpm test` 的客户端、启动及 Node runtime 边界组合为 41 passed、1 skipped。真实 Auth 客户端用例已在 P10 会话单独启用运行两次通过。
- Electron main 与 preload 实际构建通过，未启动应用；构建产物包含项目助手 IPC，契约包均已内联，preload 唯一外部 require 为 electron。修正了原适配器在沙箱 preload 中引入 node:crypto 的问题，改用既有 Web Crypto 模式。
- 默认 Bun 测试器首次在并发 HTTP fixture 的清理 hook 超时；依据仓库既有 Node runtime 划分，将身份客户端、SSE、真实 Auth 三项网络测试放进 Node 进程，标准命令重跑通过。没有跳过这些用例或增加超时。
- 构建配置既有 8 项测试通过；新增启动诊断回调脱敏 3 项测试通过。主进程启动诊断不再把 URL 的 code/state/access_token/refresh_token 查询或片段写入日志。
- `check:code-quality:changed` 对 P00 基线后的 27 个 JS/TS 文件通过，包含类型断言、插件、type-aware 与设计系统检查；无新增规则例外。cloud 另以自身构建/类型检查验证。
- `git diff --check` 通过。未执行实际 Electron/OS keychain/OS 回调、Windows/Linux 与 P14 全流程；构建和单元测试不替代这些验收。
- 所有测试及进程启动使用 ORCA_BACKGROUND_LAUNCH=1，没有启动可见 Electron 窗口。共享服务器没有部署、迁移、重启、镜像升级或配置修改。

## 下一批可并行开发

在本轮基础上可以按既有端口并行实施 P05（持久化生成）、P06（手动上下文/快照）、P12（私有通知），以及基于 P10 bridge fixture 的 P11 界面。GLM-5.3 的 P03 适配器实测已通过，可供后续业务联调；P11 最终渲染验证需要 `$electron` 与隐藏 Playwright CDP，本会话技能目录未提供 `$electron`。

P07 完整交付仍需 P04 的真实语义能力与 P06；P08 需 P05/P06/P07；P09 的同轮背景变更验收还需 P08。没有在本轮自动启动这些后续任务。

共享隧道由集成负责人创建，验证结束后只关闭了对应 SSH 进程。各执行者已清理自己创建的数据库、角色、Auth 账号及测试记录；MemoryCore 的早期探针只证明 L0 清理，最终探针的派生层清理边界详见 P04 证据。

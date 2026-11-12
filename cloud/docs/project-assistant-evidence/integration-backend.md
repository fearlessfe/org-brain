# P01/P02 后端集成验证

日期：2026-11-12。状态：本地后端接线、正式迁移、独立 PostgreSQL 与构建产物验证通过；没有部署共享服务。

分支：`project-assistant/p01`。代码提交：`94e4688a695d05d65df292a8993a67dfa438ce8e`。基线：`6fede3e3fe`（含 P01/P02/P03）。manifest 由集成负责人独占，本提交不包含共享 package.json 改动；下文给出必须一起合入的 scripts。

## 本次行为变化

- `dist/index.js` 在完整 runtime DB + Auth 配置下挂接 P01 JWT middleware 与 P02 六个 operation 路由；未配置业务环境仍仅提供健康/能力路由。部分配置、无效 URL 或不安全 runtime 角色明确启动失败，日志不包含连接串、签名密钥或库异常。
- runtime 与 migration 使用不同环境变量和独立角色。启动在监听前检查实际数据库身份，拒绝 superuser、BYPASSRLS、CREATEDB、CREATEROLE，以及数据库/schema/表等关系的直接或间接 owner；要求业务 schema USAGE。启动不自动迁移或授权。
- 归档必须等待 P05 的事务内活动 turn 检查，目前返回 501 `unsupported-capability`，不会注入空回调放行。项目创建/列表/改名、对话创建/列表、消息读取可用。
- 正式迁移 001 `project-domain` 使用原 P02 SQL，内容不变，SHA-256 为 `e941c66ccf12ca7bdef5e352befff4b17076138b8ed528c1fdf786da1ce0edbf`。构建复制 SQL 到 dist；显式 `dist/postgres/migrate.js` 校验并执行注册表，不读取 runtime URL 作为回退。
- 真实 DB fixture 复用正式 registry，并创建相互独立、非 superuser 的 migration/runtime 角色。运行角色只有业务 DML 与序列 USAGE，没有迁移台账/DDL 权限；授权仍在业务事务中实现，未宣称实施 RLS。
- `startServer` 现在异步返回 `{ server, stop }`，调用方已迁移。幂等停止关闭 HTTP listener 并释放连接池；主入口保持固定事件名的错误输出。

## 环境与验证

macOS arm64；独立本地 PostgreSQL **17.11** cluster、随机 loopback 端口；Node **26.11.1** / **24.22.3**；cloud pnpm **10.34.6**、TypeScript **5.9.3**、Vitest **4.1.11**。所有测试和启动均设置 `ORCA_BACKGROUND_LAUNCH=1`，没有启动 Electron。没有连接共享数据库、执行共享迁移或改变远端服务。

| 检查/命令 | 退出码 | 实际结果 |
| --- | --- | --- |
| cloud `pnpm install --frozen-lockfile --ignore-scripts` | 0 | 独立 worktree 依赖安装 |
| cloud `pnpm --filter @orca-cloud/project-assistant typecheck` | 0 | Node 26/24 均通过 |
| 同包 `build` | 0 | Node 26/24 均通过，dist 包含正式 SQL |
| 注入隔离库 URL 后，同包 `test` | 0 | 9 个文件、82 项通过，无跳过；Node 26/24 均通过 |
| 最后补充关系所有权检查后，同包 `test src/backend.postgres.test.ts` | 0 | Node 24，受影响的 4 项 HTTP/数据库集成再次通过；随后 typecheck/build 和构建产物黑盒再次通过 |
| 构建产物独立进程检查 | 0 | Node 26 和 Node 24 均通过，详情见下表 |
| `git diff --check` / `git diff --cached --check` | 0 | 无空白错误 |

82 项中包含 P02 原有 13 项真实数据库检查、新增 4 项真实 HTTP/数据库检查、新增 11 项配置检查，以及既有 P00/P01/P03 用例。新增 HTTP 检查使用实际 P01 `jose` 验签、真实 Hono TCP listener 和非 owner runtime 数据库角色：401、非法 JSON/伪造身份字段 400、两账号隔离 404、并发同 requestId 幂等、冲突 409、六动作成功路径、归档 501 且未写入、拒绝 schema/database owner，以及未初始化 schema 时不自动迁移。对应 A01/A13/A14 的后端范围，不是整个 MVP 验收。

初次集成测试发现 Zod 对无效 URL 的 refine 仍调用 `new URL`，导致原始异常越过统一配置错误；已修正为先判断可解析，再验证协议、用户名和数据库。之后全套通过，证据未把失败运行算成功。

Node 24 命令使用 `npm exec --yes --package=node@24.22.3 -- pnpm ...`。代码格式化用 oxfmt 0.73.0 与仓库相同参数，仅临时移除 cloud 排除，不改根格式规则。

## 正式 Node 入口和打包 SQL

在同一独立 cluster 内，临时标准库 harness 创建随机数据库及两个角色，通过环境向子进程传递 URL/密钥，不打印或写入凭据。它直接运行 `node dist/postgres/migrate.js` 与 `node dist/index.js`；Node 24 复验通过 `npm exec --yes --package=node@24.22.3 -- python3 <临时 harness>` 保证其子进程使用 Node 24。harness、结果临时文件与 cluster 已清理。

| 实际操作 | 观察结果 |
| --- | --- |
| 只传 runtime URL 启动服务 | 退出 1；仅固定 startup_failed 事件，无 URL/密码 |
| 完整配置指向尚未初始化的测试库 | 退出 1；查询证实 `project_assistant` schema 仍不存在 |
| migration 命令只有 runtime URL | 退出 1，不回退使用 runtime 连接 |
| 使用专用 migration URL 执行两遍正式迁移 | 两次退出 0；迁移台账仅 1 条；dist SQL 摘要与注册表一致 |
| 使用 migration owner 启动业务服务 | 退出 1，不允许其作为 runtime |
| 没有业务配置启动正式入口 | health 200，业务 operation 404 |
| 最小权限 runtime + 实际 P01 验签 | 未认证 401；创建和列表 200；同请求重试返回相同项目；伪造身份字段 400 |
| 请求归档 | 501 `unsupported-capability`，项目仍 active |
| SIGTERM 后再次启动同一数据库 | 正常退出，重启后仍能读取之前创建的项目 |
| 清理 | 子进程、随机测试库与角色全部移除 |

## 必须由集成负责人一起注册的 scripts

```json
{
  "build": "tsc -p tsconfig.build.json && node scripts/copy-postgres-assets.mjs",
  "premigrate": "pnpm run build",
  "migrate": "node dist/postgres/migrate.js",
  "pretest:postgres": "pnpm --filter @orca-cloud/project-assistant-contract build",
  "test:postgres": "node scripts/check-postgres-test-env.mjs && vitest run src/project-domain/project-domain.postgres.test.ts src/project-domain/messages.postgres.test.ts src/project-domain/migrations.postgres.test.ts src/backend.postgres.test.ts"
}
```

部署与最小权限说明已更新 [服务 README](../../apps/project-assistant/README.md)。本地构建验证已使用负责人复制的 build/migrate 配置；本任务不 stage manifest 或 lockfile。

## 清理、限制与剩余依赖

清理前实查剩余随机任务数据库 **0**、runtime/migration 角色 **0**（排除控制库）；随后停止整个本任务 PostgreSQL cluster 并删除其临时目录、控制库与临时 harness。没有遗留服务 listener，没有修改或关闭共享 SSH 隧道。

本轮 JWT 来自独立测试签名密钥，**完整真实 Supabase Auth → 本地业务 HTTP 未执行**。P01 既有证据已经验证真实 Auth → 专属受保护测试路由，不能把两个独立结果冒充完整链路。P10 桌面联调、P05 归档/turn 协调、P06/P07 上下文/记忆、P12 通知、共享数据库迁移/发布及 Windows/Linux 都未执行；模型/记忆能力仍不因本次业务接线而标为 supported。

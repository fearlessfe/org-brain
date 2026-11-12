# 第四批真实联调验收准备

日期：2026-11-12。分支：`project-assistant/acceptance-batch04`。基线：`2a62eaf7f2`。

状态：预检入口与确定性测试已验证；真实服务联调和 P14 总验收未执行。本轮未安装依赖、读取凭据文件、请求外部服务、部署或启动 Electron。

## 可执行预检

仓库根目录执行：

```sh
ORCA_BACKGROUND_LAUNCH=1 node cloud/apps/project-assistant/scripts/acceptance-readiness.mjs
ORCA_BACKGROUND_LAUNCH=1 node --test cloud/apps/project-assistant/scripts/acceptance-readiness.test.mjs
```

可在预检命令末尾指定 `postgres`、`auth`、`model`、`memory-transport`、`desktop-auth`、`semantic`、`realtime` 或 `electron`。缺省检查全部项。预检直接由 Node 运行，不依赖两个 workspace 的安装或构建。

入口只检查进程环境中变量是否存在、已安装依赖目录、现有测试文件和本地 Electron 技能路径。它不读取 `.env`，不联网、不启动子进程，也不输出 URL 或配置值。PostgreSQL 测试仅接受名称为 `project_assistant_p02_*` 的隔离控制库。真实测试仍负责验证完整配置与权限。

存在缺项时退出 1，输出 `blocked`。单项前置条件齐全时退出 0，输出 `prerequisites-present`。两种结果中的 `acceptance` 始终是 `not-executed`。前置条件存在不证明连通性或业务通过。

每个已有真实入口附带 `next.cwd`、`next.environment`、`next.command`。命令保留原入口的构建步骤。桌面 Auth 明确设置 `ORCA_REAL_PROJECT_ASSISTANT_AUTH_TEST=1`，避免默认跳过被计作真实通过。MemoryCore 使用 `--transport-only`，只表示 L0 传输检查，不表示语义召回通过。

## 当前环境和验收边界

本轮在 macOS arm64、Node 26.11.1 的独立 worktree 中运行。当前子会话没有注入任何非空 `PROJECT_ASSISTANT_*` 环境变量，工作区尚未安装根目录或 cloud 依赖。这里没有复制主工作区的凭据或依赖，不能据此断言已部署服务缺少配置。

| 链路 | 可复用入口和既有证据 | 本轮结果及剩余条件 |
| --- | --- | --- |
| PostgreSQL | 服务 `test:postgres`；[第三批组合验证](parallel-batch-03-merge.md) | 本轮未执行。需要隔离控制库和 cloud 依赖；既有组合通过不代表外部服务通过 |
| Auth 与测试邮件 | 服务 `test:real-auth`；[身份集成](integration-backend.md) | 本轮未执行。需要受控注入 Auth、JWT、service-role 和 Mailpit 配置 |
| 桌面 Auth 客户端 | `src/main/project-assistant/project-assistant-real-auth.test.ts`；[P10](P10.md) | 本轮未执行。已有证据覆盖真实 Auth，未覆盖实际 keychain、OS 回调或 UI |
| 模型 | 服务 `test:real-model`；[GLM-5.3](P03-bigmodel.md) | 本轮未执行。已有 9 次提取、2 次计数、2 次流式通过；业务持久化与 P08 同轮流程需新验证 |
| MemoryCore L0 | 服务 `test:real-memory --transport-only`；[P04](P04.md) | 本轮未执行。仅关键词传输、来源、隔离、清理；不能替代 A18 语义召回 |
| MemoryCore 语义及派生删除 | [P04](P04.md)、[P07](P07.md) | 未验收。现有适配器明确只验证 L0，默认 semantic 返回 unsupported。既有实例证据为 embeddingService=false，本轮未重新查询共享实例 |
| 私有 Realtime | [P12](P12.md)、[第三批组合验证](parallel-batch-03-merge.md) | 未验收。已有本地 HTTP、WebSocket 和 PostgreSQL 策略 fixture。仍需真实策略部署、private join、发布、JWT 轮换、撤权和双客户端验证 |
| 隐藏 Electron | 既有 AGENTS 约束和第三批记录 | 未执行。两个本地技能根和插件缓存均未找到 `electron/SKILL.md`，也没有项目助手完整真实 UI 验收入口。未使用 computer-use 或显示窗口 |

P14 必须在 P08 与 P13 集成后的同一提交执行注册、项目、聊天保存背景、新对话使用背景、方案生成、修订、退出重开流程。A02、A04、A06、A07、A08、A15 的自动提取部分等待 P08。A16 还需用户审阅真实方案。A18、A19 和 A20 不能由上述 fixture 代替。真实语义初验按计划每个场景至少三次，保存全部结果；Windows 和 Linux 本轮未执行。

## 验证和清理

| 命令 | 退出码与结果 |
| --- | --- |
| `ORCA_BACKGROUND_LAUNCH=1 node --test cloud/apps/project-assistant/scripts/acceptance-readiness.test.mjs` | 0；7 项通过，无跳过 |
| `ORCA_BACKGROUND_LAUNCH=1 node cloud/apps/project-assistant/scripts/acceptance-readiness.mjs` | 1，预期；所有真实验收均保持 `not-executed`，缺项明确列出 |
| `ORCA_BACKGROUND_LAUNCH=1 node cloud/apps/project-assistant/scripts/acceptance-readiness.mjs invalid-target` | 1，预期；返回固定可选项，不回显参数 |
| `git diff --check` | 0 |

测试覆盖缺配置、脱敏、完整前置条件仍未执行、业务数据库拒绝、无效 URL、关键词与语义分离、缺 Electron 技能、桌面真实测试显式启用和后台启动约束。只创建随机临时目录，测试结束自动删除。未创建数据库、账号、模型请求、MemoryCore 数据或网络监听器；没有共享环境清理操作。

本轮没有修改生产实现、公共契约、manifest、lockfile、CI 或既有真实探针。新增入口尚未注册到 CI，可由集成负责人采用上面的零依赖命令。

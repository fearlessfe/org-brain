# 在客户端体验工作空间 MVP

工作空间入口在 Orca 左侧导航，创建时只填写名称。上下文、对话和方案保存在服务端；每个工作空间通过稳定 ID 对应独立的 TencentDB MemoryCore 范围。它使用独立账号，和 Orca Cloud 登录分开。

## 当前电脑的开发环境

本机配置和演示账号保存在 `.audit/project-assistant-client-private/`，该目录已排除 Git；服务端与客户端配置分开。当前业务服务、数据库和 Realtime 运行在独立开发实例 `orca-assistant-client-realtime`，业务数据保存在该实例的 PostgreSQL 持久卷。语义记忆另存于该实例的独立 MemoryCore 持久卷，Ark 桥接和记忆服务只在容器网络命名空间内监听 loopback。本机 `pgdata/` 和 `realtime/business.sql` 保留迁移前的数据；它们不会继续接收新写入。关闭客户端或本机不会删除远端数据，也不要删除私有目录来“重置测试”。

本轮已保持开发隧道运行。关闭或重启电脑后，先在一个终端运行以下连接脚本，并保持终端运行；它转发业务 API、自有 Auth、Realtime 和开发收件箱：

```sh
ORCA_BACKGROUND_LAUNCH=1 python3 .audit/project-assistant-client-private/services.py
```

在另一个终端，从仓库根目录启动源码客户端：

```sh
pnpm dev:project-assistant --config .audit/project-assistant-client-private/client.json
```

`--check` 只检查业务服务和账号服务能否连接，不启动窗口。启动器先检查连接，再复用 `pnpm dev`；它只把客户端配置传给 Orca，不传入业务数据库、模型或 Auth 管理密钥。默认使用用户目录中的 `.orca/project-assistant/<配置路径摘要>/` 保存独立客户端状态，避免占用平时使用的 Orca profile；短路径也避免 macOS/Linux 的本地 socket 路径超限。用户自己运行上述命令会正常显示窗口；代理验证始终设置 `ORCA_BACKGROUND_LAUNCH=1`，不显示或激活窗口。

进入“工作空间”，使用 `demo-account.json` 内的邮箱和密码登录。连接地址更新后可能需要重新登录，原账号和项目数据仍保留。`Desktop MVP 0b6227fc` 包含本轮实际生成、修订和采纳的方案；`Desktop realtime a2bd83f4` 保留两客户端同步验证记录；`Desktop memory 816bc919` 保留正式背景保存、删除、恢复后的三份方案与语义记忆输入，`Desktop discussion 1 e31d10e0` 保留未确认讨论、跨会话方案和修改背景后的核对结果；也可创建自己的项目。注册邮件只发到开发收件箱 [Mailpit](http://localhost:18903)，不会发往真实邮箱。注册及找回密码已通过真实邮件链接、客户端回调处理、重启后 PKCE 和密码更新验证。浏览器经操作系统唤起正确客户端实例仍未验证；首次体验可使用已确认的演示账号。

## 操作路径

| 要做的事         | 客户端操作                                                |
| ---------------- | --------------------------------------------------------- |
| 建立工作空间     | 工作空间 → 新建工作空间 → 名称 → 创建                   |
| 讨论项目         | 创建工作空间后直接进入 General 全员讨论 → 输入消息并发送；其他议题可新建对话 |
| 直接保存背景     | 上下文 → 添加背景 → 保存；保存回执显示版本              |
| 纠正或删除背景   | 上下文条目上的编辑、删除；历史版本可查看并恢复为新版本  |
| 从聊天保存背景   | 消息中明确要求“记住”或“确定”；以应用保存回执为准          |
| 处理待定建议     | 建议背景 → 核对原文来源及变更 → 接受或拒绝                |
| 创建方案         | 对话 → 生成方案 → 填写标题、要求 → 发送；完成后打开方案页 |
| 同时修改背景并出方案 | 在方案请求中明确写出要保存的新背景，并要求保存后生成；核对保存回执与方案的背景版本一致 |
| 修订方案         | 方案 → 选择版本 → 修订此版本 → 提交要求；旧版本保留       |
| 核对生成依据     | 方案 → 查看生成输入，查看背景版本、内容和记忆状态         |
| 采纳方案中的建议 | 方案 → 保存建议为背景 → 填写来源章节与采纳内容 → 保存     |
| 停止或重试       | 生成中的停止按钮；失败后用重试生成，不重复发送原消息      |
| 管理工作空间     | 工作空间标题旁的改名、归档；归档后恢复可继续修改              |

模型请求可能失败。界面保留失败信息和重试入口；背景已保存但回答失败时，保存状态与回答状态分开显示。当前已启用真实私有实时通知，另一客户端的背景修改和归档状态会自动更新；若连接报错，可使用“刷新并重新连接更新”。连接脚本会在 SSH 退出后按 5–30 秒间隔重连；脚本自身已关闭时重新运行，再用启动器 `--check` 核对连接。正式保存的背景已接入语义记忆：在方案中打开“查看生成输入”，可核对是否使用了语义召回及原始来源。索引异步更新，未完成或服务不可用时会明确显示降级，正式背景仍可用于生成。已完成的未确认讨论也可跨会话召回，保留原消息、作者和版本来源，作为未确认材料使用。修改或删除项目背景后，旧版本讨论不再自动注入新生成；原聊天历史仍可查看。项目背景页会显示记忆同步状态，并提供手动检查入口。L1–L3 派生记忆仍未启用，当前结果不等于完整 A18/A19 验收。

## 工作空间创建与上下文关联（2026-11-13）

入口现为“工作空间 / Workspaces”，创建表单仅含名称。进入该页面后，左侧全局导航保留，本地项目、文件夹及工作树创建操作隐藏；返回其他页面后恢复。

真实隐藏 Electron 检查已通过：仅填名称创建空上下文 v0，保存上下文后真实 MemoryCore 索引同步，重命名保留原 ID 和上下文，同名工作空间使用不同 ID 且内容隔离。最终一次运行 1 项通过，12.7 秒，证据目录 `.audit/project-assistant-client-private/runs/1de0a47db5074840b9b3453989e1b007/`。此前一次运行暴露全局本地创建入口混淆，修复后保留失败证据；另一次停在同名创建的测试等待条件，已改为等待创建表单关闭再继续。

```sh
ORCA_BACKGROUND_LAUNCH=1 PROJECT_ASSISTANT_E2E_SEMANTIC_MEMORY=1 \
  python3 .audit/project-assistant-client-private/verify.py \
  tests/e2e/project-assistant-real-workspace.spec.ts
```

本项证明名称创建、现有记忆同步和身份隔离，不替代 A18/A19 的完整语义及派生记忆验收。

## 可复验的客户端检查

默认入口测试不访问真实账号或模型：

```sh
ORCA_BACKGROUND_LAUNCH=1 pnpm run test:e2e tests/e2e/project-assistant.spec.ts --workers=1
```

真实流程使用 `project-assistant-real.spec.ts`、`project-assistant-real-operations.spec.ts` 和 `project-assistant-real-realtime.spec.ts`（均在 `tests/e2e/`），覆盖方案与重启、背景历史、双客户端冲突、聊天候选、停止重试及自动同步。须提供客户端连接变量，以及 `ORCA_REAL_PROJECT_ASSISTANT_UI=1`、`PROJECT_ASSISTANT_E2E_EMAIL`、`PROJECT_ASSISTANT_E2E_PASSWORD`；实时用例还要求 `PROJECT_ASSISTANT_REALTIME_URL`。账号应为专用开发账号；测试会保留项目以便人工复查。额外设置 `PROJECT_ASSISTANT_E2E_REGISTER=1` 和 `PROJECT_ASSISTANT_AUTH_MAILPIT_URL` 可从客户端注册，并通过真实 Mailpit 邮件确认。此确认步骤不证明操作系统回调。

本机已经保存了不输出凭据的运行脚本：

```sh
ORCA_BACKGROUND_LAUNCH=1 python3 .audit/project-assistant-client-private/verify.py
```

该脚本使用现有 e2e 构建；修改桌面代码后先执行 `ORCA_BACKGROUND_LAUNCH=1 pnpm exec electron-vite build --mode e2e`。真实模型流程最多通过界面显式重试一次，并保存失败截图及报告注释；不能将重试后的通过写为无失败运行。本机脚本为每次运行在 `.audit/project-assistant-client-private/runs/` 下生成独立证据目录，避免复验覆盖前次结果；直接运行 Playwright 的默认输出仍为 `test-results/`。截图与 trace 可能包含开发账号信息，分享前需脱敏。

所有自动化窗口保持隐藏。重启测试复用同一隔离 profile；仓库的 macOS 测试启动器使用 mock keychain，因此这项测试证明应用会话持久化，不证明真实系统钥匙串授权。启用记忆后的五项基础流程复验全部通过；语义记忆专项也通过正式背景召回、删除、恢复验证，合计六项真实客户端检查。当前结果见[语义记忆客户端记录](../../docs/project-assistant-evidence/P14-client-memory.md)，原实时通知部署细节见[实时通知记录](../../docs/project-assistant-evidence/P14-client-realtime.md)。本轮另有四项网络专项通过，覆盖背景草稿/同步及回答流在直接断开与静默丢包后的恢复；见下文网络记录。Windows/Linux、OS 邮件回调、派生记忆和完整故障矩阵仍待独立验收。撤权后的项目清除及恢复权限后的重新读取已完成真实客户端验证。

语义记忆专项验证（会调用真实模型并保留三个方案）：

```sh
ORCA_BACKGROUND_LAUNCH=1 PROJECT_ASSISTANT_E2E_SEMANTIC_MEMORY=1 \
  python3 .audit/project-assistant-client-private/verify.py \
  tests/e2e/project-assistant-real-memory.spec.ts
```

网络恢复专项使用独立 loopback TCP 代理模拟直接断开和静默丢包；不会停止现有开发服务或隧道。背景检查覆盖草稿、双客户端冲突和恢复同步，回答流检查核对重连前后的同一生成 ID 和次数，不通过“重新生成”掩盖断线。也会保留实际生成的回答：

```sh
ORCA_BACKGROUND_LAUNCH=1 python3 .audit/project-assistant-client-private/verify.py \
  tests/e2e/project-assistant-real-network.spec.ts \
  tests/e2e/project-assistant-real-stream-network.spec.ts
```

结果与已发现的问题见[客户端网络恢复记录](../../docs/project-assistant-evidence/P14-client-network.md)。这些测试只允许显式配置的 loopback HTTP 开发入口，Auth 与 Realtime 保持同源。

未确认讨论专项（连续三轮，禁用失败后的自动重试）：

```sh
ORCA_BACKGROUND_LAUNCH=1 PROJECT_ASSISTANT_E2E_SEMANTIC_MEMORY=1 \
  python3 .audit/project-assistant-client-private/verify.py \
  tests/e2e/project-assistant-real-discussion.spec.ts
```

该检查从普通聊天开始，通过界面等待索引同步，在新会话生成方案并核对原消息来源，再编辑项目背景，验证旧讨论不进入新版本的生成输入。

三轮首次运行与状态刷新修正后的复验均通过，完整边界和证据见[讨论记忆客户端记录](../../docs/project-assistant-evidence/P14-client-discussion.md)。

生成期间修改背景专项（真实模型，两个隐藏客户端，三轮）：

```sh
ORCA_BACKGROUND_LAUNCH=1 python3 .audit/project-assistant-client-private/verify.py \
  tests/e2e/project-assistant-real-context-race.spec.ts
```

第一客户端生成期间，第二客户端把背景从离线桌面改成在线网页。旧生成应显示版本冲突，不能保存正式方案；点击“重试生成”后，原消息仍只有一条，新方案使用最新背景。此检查发现并修复了方案完成时遗漏背景版本比较的问题；首次失败与修复记录见[生成期间修改背景](../../docs/project-assistant-evidence/P14-client-context-race.md)。

同一消息保存背景并生成方案的三轮检查，以及实际背景保存失败后的恢复：

```sh
ORCA_BACKGROUND_LAUNCH=1 \
  PROJECT_ASSISTANT_E2E_CONTEXT_SAVE_CONFIG=.audit/project-assistant-client-private/account-access/database.json \
  python3 .audit/project-assistant-client-private/verify.py \
  tests/e2e/project-assistant-real-context-plan.spec.ts
```

不提供数据库故障配置时，只运行三个正常语义轮次，故障场景明确跳过。故障配置仅由测试进程读取；只临时阻止本次独立测试项目的背景保存，并在结束时移除注入。检查记录见[同一消息保存背景并生成方案](../../docs/project-assistant-evidence/P14-client-context-plan.md)。模型正文说“已保存”不能替代应用保存回执；可从背景条目查看原消息，再从方案查看实际生成输入。

提取期间的双客户端修改检查：

```sh
ORCA_BACKGROUND_LAUNCH=1 python3 .audit/project-assistant-client-private/verify.py \
  tests/e2e/project-assistant-real-extraction-race.spec.ts
```

另一客户端在提取期间保存的最新背景会保留，旧提取结果转为候选。过期候选点击采纳后会显示“需要复核”；从“项目背景”查看最新内容、手动编辑并保存为新版本。实际操作、阶段重叠及原消息证据见[提取冲突记录](../../docs/project-assistant-evidence/P14-client-extraction-race.md)。

分阶段停止与旧停止请求检查：

```sh
ORCA_BACKGROUND_LAUNCH=1 \
  PROJECT_ASSISTANT_E2E_TURN_AUDIT_CONFIG=.audit/project-assistant-client-private/account-access/database.json \
  python3 .audit/project-assistant-client-private/verify.py \
  tests/e2e/project-assistant-real-stop.spec.ts
```

该配置仅用于测试进程只读核对本次尝试和事件，不修改业务数据。提取阶段停止不会保存新背景；正文阶段停止会保留此前已提交的背景，并提示回答未完成。显式重试沿用原消息，旧尝试的停止请求不得影响新尝试。详细证据与边界见[停止与重试记录](../../docs/project-assistant-evidence/P14-client-stop.md)。

方案最终保存失败检查（新建及修订）：

```sh
ORCA_BACKGROUND_LAUNCH=1 \
  PROJECT_ASSISTANT_E2E_PLAN_SAVE_CONFIG=.audit/project-assistant-client-private/account-access/database.json \
  python3 .audit/project-assistant-client-private/verify.py \
  tests/e2e/project-assistant-real-plan-save.spec.ts
```

配置仅由测试进程读取，只临时阻止本次测试项目的方案版本写入。失败时正文可以保留供查看，但不能作为正式方案；修订失败应保留已有版本。点击“重试生成”会沿用原消息，成功后才新增正式版本。检查方式及边界见[方案保存失败记录](../../docs/project-assistant-evidence/P14-client-plan-save.md)。

账号与权限专项见[验证记录](../../docs/project-assistant-evidence/P14-client-account-access.md)。找回密码的界面入口是登录页“忘记密码”→ 发送邮件 → 打开验证链接 → 客户端“修改密码”→ 保存；修改后旧密码应不能登录。开发邮件只在 Mailpit 中查看。

邮件专项使用邮件中的原始 HTTP 地址；当前开发环境的邮件入口与客户端 Auth 入口端口不同，须显式声明允许的邮件 origin：

```sh
ORCA_BACKGROUND_LAUNCH=1 PROJECT_ASSISTANT_AUTH_EMAIL_LINK_ORIGIN=http://localhost:18900 \
  python3 .audit/project-assistant-client-private/verify.py \
  tests/e2e/project-assistant-real-account.spec.ts
```

撤权专项只针对本次创建的测试项目临时修改成员状态，并在 `finally` 中恢复，不提供产品内的成员管理入口。配置文件仅由测试进程读取，不能把管理数据库 URL 加入桌面客户端配置：

```sh
ORCA_BACKGROUND_LAUNCH=1 \
  PROJECT_ASSISTANT_E2E_MEMBERSHIP_CONFIG=.audit/project-assistant-client-private/account-access/database.json \
  python3 .audit/project-assistant-client-private/verify.py \
  tests/e2e/project-assistant-real-access.spec.ts
```

# 客户端真实业务验证

日期：2026-11-13，macOS arm64。目标是让当前源码客户端连接真实开发业务服务，并保留数据供继续操作。没有修改远端共享服务、数据库或 MemoryCore 配置，也没有发布安装包。

后续已接通独立开发实例的真实 Realtime，完整五项客户端复验通过；当前启动环境与新发现的发布器修复见 [实时通知验证记录](P14-client-realtime.md)。以下保留最初本机数据库、未启用通知时的验证经过。

正式背景的真实语义记忆也已接入并完成客户端保存、删除、恢复验证，见[语义记忆记录](P14-client-memory.md)。未确认讨论与派生记忆仍不在已通过范围。

## 本轮交付

- `pnpm dev:project-assistant --config <client.json>`：复用现有开发启动器，先检查业务 API 和 Auth 可达性；客户端配置只接受公开连接字段，移除继承的项目助手服务端环境变量。
- 按配置路径分配独立、持久化的客户端 profile，位于用户目录 `.orca/project-assistant/<摘要>/`。实际启动曾发现仓库内的长 profile 路径使 Unix socket 返回 EINVAL，改用短路径后重新启动验证通过。
- 本机独立 PostgreSQL 数据目录、正式迁移 001–006、受限 runtime 角色、真实自有 Auth 隧道和真实 GLM-5.3 业务服务。数据及专用开发账号保留，私有配置不进入 Git。
- 未配置实时通知时，界面改为明确提示“实时更新暂不可用，其他窗口修改后请刷新”，不再将整个功能描述为不可用。
- [启动与操作指南](../../infra/project-assistant/client-validation.md)。最新演示项目 `Desktop MVP 2dd4c26d` 包含两版实际生成的方案和采纳记录；其他 Desktop MVP 项目保留此前验证状态。

## 已执行的证据

| 检查 | 实际结果 |
| --- | --- |
| 原有隐藏 Electron 入口测试 | 2 项通过，账号表单切换、无配置错误状态；重新 e2e 构建 |
| 真实客户端注册 | 在客户端填写注册表单；真实 Mailpit 邮件 token 确认后，从客户端密码登录成功；确认不是 OS 回调 |
| 完整真实客户端流程 | 两个 real spec 最终 4 项通过，5.3 分钟；未走 renderer bridge mock 或模型 fixture；本轮未触发失败后的自动化补救重试，停止后的显式重试单独验证通过 |
| 项目与背景 | 客户端创建无文件夹项目；手工新增背景 v1、纠正为 v2；重新登录后读回原内容 |
| 方案 | 客户端生成 v1、查看正式输入中的背景 v2、修订为 v2；选择历史 v1 并比较渲染正文，旧正文保持不变 |
| 登录与恢复 | 退出后原项目内容从界面消失；重新登录、renderer reload 后能读回背景和方案；实际关闭并重新启动 Electron，登录会话和项目列表恢复 |
| 窗口 | 每个真实 E2E 流程检查 BrowserWindow.isVisible()，所有窗口均隐藏；所有代理启动设置 ORCA_BACKGROUND_LAUNCH=1 |
| 真实开发启动命令 | 使用独立 profile 和实际开发 launcher，Playwright CDP 打开项目助手并确认邮箱表单渲染；验证后关闭该隐藏客户端，服务继续运行 |
| 界面行为测试 | `project-assistant-view.test.tsx` 9 项通过 |
| 启动配置边界 | Node tests 3 项通过：服务端密钥不继承、拒绝混用服务端配置、拒绝不完整或错误类型配置 |
| 桌面类型与质量 | 全量 `pnpm tc`、changed-code-quality、格式与 diff 检查通过 |
| 全量 E2E 类型检查 | 未通过；仓库已有跨测试目录的类型错误，新建客户端 spec/helper 未出现在错误列表，不能称全量类型检查通过 |

最终截图保存在 `.audit/project-assistant-client-private/runs/45039b017a5b4c588432f60148edc338/` 下各用例目录，包含 `project-assistant-plan-history.png`、`context-concurrent-edit.png`、`chat-context-and-retry.png`。已查看方案和聊天截图；部分 tab 的动画指示器截图时尚未完成过渡，版本与内容另由 DOM 断言核对。真实开发启动截图为私有目录中的 `dev-account.png`。

## 失败与复验

前两轮因新测试的定位器不匹配当前 UI 而主动中断：先把方案输入当作 Message，再等待实际不显示的 Completed 文案。修正为 Plan request / Revision request，以及实际助手消息和正式方案版本的 DOM 证据；没有因此修改产品行为。

早期第三轮真实模型请求失败，界面显示 Model request failed 和重试入口；未产生正式答案。该次没有请求阶段诊断，原因未确定，不能追认为已修复。之后本机服务接入已有脱敏模型诊断器。测试最多允许一次失败后的界面显式重试，若触发则保存失败截图、日志和测试注释，并检查用户消息没有重复；最终成功轮未触发此补救路径。另一个专门用例实际执行停止后重试并通过，不能用它代替所有故障阶段的重试验收。

原始运行日志保存在 `/tmp/orca-client-real-ui.log`、`/tmp/orca-client-real-ui-second.log`、`/tmp/orca-client-real-ui-third.log`、`/tmp/orca-client-real-ui-fourth.log`，服务阶段日志为 `/tmp/orca-client-services.log`。这些是本机运行证据，不是远端 CI 或跨平台结论。

## 未完成的边界

这轮证明核心客户端流程已真实接通，不代表 A01–A20 总验收完成。语义记忆和 Realtime 在此开发服务中未配置；正式项目背景注入不替代语义召回。聊天明确保存、候选采纳和拒绝、手动删除与历史恢复、停止后重试、双客户端手动编辑冲突均已通过真实客户端验证；各阶段失败重试、自动提取并发冲突、跨客户端撤权及实时广播仍待专项验证。

macOS 仓库测试启动器使用 mock keychain，重启用例证明同 profile 的凭据文件与会话恢复，不证明实际系统钥匙串授权。真实开发启动检查只到登录页，没有触发系统钥匙串对话框。OS 邮件确认/找回回调、Windows/Linux、实际共享服务发布和备份恢复继续待验收。完整 MVP 目标保持未完成。

## 补充真实操作验证与修复

增加 `project-assistant-real-operations.spec.ts`，通过真实 UI 验证手动背景删除、查看历史并恢复为新版本、两个隐藏客户端的编辑冲突及草稿保留、改名、归档和恢复。这部分首次执行通过；两个客户端使用同账号、独立 Electron 进程和 profile，不能替代同主进程窗口广播或私有 Realtime 验收。

聊天场景发现并修复以下问题，失败记录不由最后复验替代：

1. **候选已保存但窗口没有显示。** `Desktop chat 6b417413` 的真实 API 返回一个 pending 候选、背景仍为 v1；页面却没有待确认条目。当前 turn 结束只刷新了消息和方案，依赖未启用的私有通知更新候选。终态处理现在补读候选；新增单测覆盖回答完成和提取后回答失败两种情况，没有把候选写入正式背景。
2. **重试后台完成，客户端仍等待。** `Desktop chat 02a06f2e` 的实际 attempt 2 已 completed，4 条用户消息、4 条助手消息，没有重复提交；界面仍停留在 Waiting to generate。main 从序号 0 补读时遇到 attempt 1 的 cancelled 就结束订阅。现在先通过既有 getTurn 确定当前 attempt，跨旧 attempt 推进游标但不向 IPC 发送旧事件，只让当前 attempt 的终态关闭连接。没有新增 wire 字段或 opcode。真实 HTTP/SSE 测试覆盖旧终态与新检查点同连接、分连接补读两种情况。
3. **普通聊天输出消息 JSON 包装。** 上述项目的两条助手消息含 messageId/author/text 包装；旧测试只检查有助手消息，未识别正文问题。普通聊天输入模板升级为 `project-context-input-v2`，明确元数据不是输出格式；继承此输入的方案模板升级为 `project-plan-input-v3`。UI 测试新增正文不得含消息包装字段的检查。没有在 renderer 猜测或拆解模型正文，也没有回写旧历史。

修复后：桌面状态测试 21 项通过；main/preload 相关测试 46 项通过，1 项真实 Auth 专用用例按默认条件跳过；上下文快照测试 16 项通过；独立临时 PostgreSQL 上的后端组合测试 4 项通过，临时控制库已清理，保留的开发业务库未用于故障测试。全量 `pnpm tc` 和 changed-code-quality 均通过。

最终完整真实复验 **4 项全部通过，5.3 分钟**：背景历史、归档与双客户端冲突 7.6 秒；聊天保存、候选采纳/拒绝与停止后重试 2.2 分钟；方案生成、修订、历史不可变与采纳建议 2.9 分钟；Electron 重启恢复 4.8 秒。保留项目分别为 `Desktop controls f82ce186 verified`、`Desktop chat fda8c52e`、`Desktop MVP 2dd4c26d`。启动器 `--check` 复查业务和账号服务均可达。

完整输出为 `/tmp/orca-client-final-real.log`；每次运行保留独立证据目录，本次为 `.audit/project-assistant-client-private/runs/45039b017a5b4c588432f60148edc338/`。此前失败日志为 `/tmp/orca-client-real-operations.log`，重试问题记录为私有目录的 `retry-before.json`，聊天输入修订后的模型阶段日志为 `/tmp/orca-client-services-format-v2.log`。

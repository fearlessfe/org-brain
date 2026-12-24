# 个人云端助理能接入哪些服务

2026-12-24 核对。本次以桌面和手机工作区中显示为「云端 Agent」的对话为准，目标是用户电脑离线时仍能查邮件、消息、文档和日程。[桌面入口](../../src/renderer/src/components/project-assistant/AssistantRooms.tsx)和[手机入口](../../mobile/src/workspaces/WorkspaceProject.tsx)都区分工作区 Agent 与普通房间。

**已实现 QQ 邮箱、网易 163 和 126 邮箱、Gmail、Google 日历与云端硬盘的个人只读查询。** 钉钉、企业微信和飞书支持[个人日程](../infra/project-assistant/release-configuration.md#钉钉企业微信和飞书个人日程)和[工作区部门成员姓名查询](../infra/project-assistant/release-configuration.md#工作区连接器)。两种授权各自管理。下表列出的消息回查、发送和编辑等其他平台能力仍待接入。

## Pi 里有什么

**云端服务通过 Pi MCP 客户端调用 Google 的只读工具。** 个人查询独立于共享会话，不在房间里加载个人插件。这里有三种执行环境。

| 执行环境 | 实际路径 | 对连接器的影响 |
| --- | --- | --- |
| 工作区云端 Agent | [提交对话](../apps/project-assistant/src/generation/turn-commands.ts)时，`piChat` 的条件包含 `!workspaceAgent`。[生成入口](../apps/project-assistant/src/backend-generation.ts)经[模型路由](../apps/project-assistant/src/official-memory/model-routing.ts)调用 Mastra。 | [模型工具清单](../apps/project-assistant/src/conversation-agent/mastra-model.ts)按会话启用提问、凭据、本地派发、项目记忆和仓库相关工具。未发现个人邮箱或办公套件工具。 |
| 普通聊天房间 | [启用 Pi 持久化](../infra/project-assistant/release-configuration.md)后，[房间代码](../apps/project-assistant/src/conversation-agent/pi-room.ts)把新建的 `createRegistry()` 直接交给 Harness。[模型适配器](../apps/project-assistant/src/conversation-agent/pi-room-provider.ts)通过[执行回调](../apps/project-assistant/src/generation/pi-chat-stream.ts)转到同一个模型端口。 | Pi 负责排队、恢复和保存回执。只改 Pi 注册表，工作区 Agent 仍然用不到新工具。 |
| 派发到执行主机的 Pi Worker | [主机适配器](../../resources/project-worker-pi/index.mjs)把传入工具注册成 `orca-workspace` 扩展。[工具定义](../../src/cli/project-execution-pi.ts)面向任务上下文、文件和交付。 | 可以借鉴扩展注册代码。它依赖执行主机在线。 |

在云端服务中用[锁定的 pi-durable 1.7.0](../apps/project-assistant/package.json) 实际运行 `createRegistry().snapshot()`，得到 **0 个扩展、0 个工具**。三个内置任务是 `pi.generation`、`pi.tool` 和 `pi.compaction`。在内存中显式加载编码与搜索扩展后，工具变为 `read`、`write`、`edit`、`bash`、`tool_search`。[Pi Durable 扩展机制](https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/README.md#extensions)

### Pi 生态可复用的包

| 包 | 现成能力 | 在本项目的用法 |
| --- | --- | --- |
| [官方 `@earendil-works/pi-mcp@1.7.0`](https://github.com/earendil-works/pi/blob/v1.7.0/packages/mcp/README.md) | 独立 MCP 客户端，支持 Streamable HTTP、stdio、工具发现与调用、OAuth 回调和令牌刷新。 | 可在云端服务单独引入，与当前 Pi 版本对齐。应用要提供凭据存储、用户隔离、操作审批和工具注册。 |
| [`@amaster.ai/pi-dingtalk`](https://pi.dev/packages/@amaster.ai/pi-dingtalk) 和 [`@amaster.ai/pi-wecom`](https://pi.dev/packages/@amaster.ai/pi-wecom) | 社区扩展，分别调用 `dws` 和 `wecom-cli` 并加载技能。 | 参考授权流程、命令和参数。生产服务可直接封装下文的官方 CLI，按账号隔离配置目录。 |
| [`@patimweb/pi-email`](https://github.com/patimweb-agents/pi-email) 和 [`pi-google-services`](https://pi.dev/packages/pi-google-services) | 前者在 Pi Coding Agent 中提供 IMAP/SMTP。后者提供 Google 服务的 MCP 程序，使用本地 OAuth 登录。 | 可供单用户试验。通用 IMAP 插件对 QQ 邮箱的兼容性仍需实测。 |
| [`pi-feishu`](https://github.com/surenkid/pi-feishu) | 通过飞书机器人把消息转给 Pi 并回传回答。 | 用于聊天入口。回查本人历史消息需另接飞书用户授权工具。 |

[Pi Coding Agent](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/docs/mcp.md) 会读取 `mcp.json`。当前云端的 Pi 路径使用 Durable 的 Harness，没有运行这个插件加载器。若今后要兼容 Coding Agent 插件，可参考 [pi-agents 独立无界面会话的做法](https://github.com/mavam/pi-agents/blob/main/changelog/releases/v0.39.0/entries/mcp-and-extension-tools-for-agents.md)。

## 国内服务

### 个人邮箱与企业邮箱

| 要接的账号 | 现成方案和授权 | 能做什么 |
| --- | --- | --- |
| QQ 个人邮箱 | 在邮箱设置开启 IMAP/SMTP，生成独立授权码。[腾讯接入说明](https://hiflow.tencent.com/docs/applications/qq-mail/) | 查询已有邮件可试社区 [mcp-email-server](https://github.com/Wh1isper/mcp-email-server/blob/main/docs/providers.md)。它通过 IMAP 搜索、读取邮件。[腾讯云 HiFlow](https://hiflow.tencent.com/docs/applications/qq-mail/) 列出的操作只有新邮件触发和发信。 |
| 网易 163、126、Yeah 和腾讯企业邮 | 可复用[同一个社区邮件连接器](https://github.com/Wh1isper/mcp-email-server/blob/main/docs/providers.md)。网易使用客户端授权码，腾讯企业邮须有管理员允许第三方客户端访问。 | 这个 [MCP 服务](https://github.com/Wh1isper/mcp-email-server) 通过本地 stdio 运行。云端部署要为用户隔离进程与凭证。建议先开放只读工具，发信再启用 SMTP 并限制收件人范围。 |
| 阿里邮箱 | [官方远程 MCP](https://help.aliyun.com/zh/document_detail/2925708.html) 要求 AI 尊享版，域管理员开启后，成员生成带有效期的令牌。 | 可按主题、正文、时间搜邮件，读附件、建回复草稿、发送和查日程。[工具列表](https://help.aliyun.com/zh/document_detail/2925708.html) |

如果只想给助理开一个独立收件箱，可用 QQ 邮箱团队的 [Agently Mail CLI](https://github.com/Tencent/AgentlyMail)。它通过微信授权，与用户原有的 QQ 邮箱隔离。

### 企业协作与历史消息

| 服务 | 接入方式 | 历史消息能查到什么 |
| --- | --- | --- |
| 飞书 | [官方远程 MCP](https://open.feishu.cn/document/mcp_open_tools/end-user-use-remote-mcp-server) 地址为 `https://mcp.feishu.cn/mcp`。用户通过 OAuth 选择工具，企业管理员可限制应用与工具范围。日历、邮箱、任务和多维表格可另接[官方 CLI](https://github.com/larksuite/cli/blob/main/README.zh.md)。 | [MCP 工具集](https://open.feishu.cn/document/mcp_open_tools/mcp-supported-tools) 支持搜索云文档、查询单聊和群聊历史、读取话题回复、筛选 @我及按消息 ID 查已读状态。密聊和保密模式消息不在读取范围内。 |
| 钉钉 | [官方 MCP 目录](https://open.dingtalk.com/) 有待办、日历、文档、AI 表格、通讯录和机器人消息。要按成员身份回顾聊天，可接[官方 DWS CLI](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/main/README_zh.md)，企业管理员开启 CLI 权限后由成员通过 OAuth 登录。 | [DWS 消息命令](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli/blob/main/skills/multi/dingtalk-chat/SKILL.md) 能查询单聊和群聊，按时间、发送人和关键词筛选，也能汇总 @我。[机器人消息 MCP](https://open.dingtalk.com/) 列出了找群、加机器人、发送和撤回消息，未列出成员历史查询。 |
| 企业微信 | [官方 wecom-cli](https://github.com/WecomTeam/wecom-cli) 用企业微信扫码授权，可查邮件、文档、微盘、待办、日程和会议纪要。[智能机器人 SDK](https://github.com/WecomTeam/aibot-node-sdk) 适合让用户在企微里直接问助理。 | [机器人长连接](https://developer.work.weixin.qq.com/document/path/101463) 接收发给机器人的单聊及群内 @ 消息。[CLI 会话列表](https://github.com/WecomTeam/wecom-cli/blob/main/skills/wecomcli-message/SKILL.md) 用于推送，不能据此回查员工聊天。需要存档时由企业另行设置[存档员工范围](https://developer.work.weixin.qq.com/document/path/91360)，核对[外部成员同意情况](https://developer.work.weixin.qq.com/document/path/91782)，再用[存档 SDK](https://developer.work.weixin.qq.com/document/path/91774) 拉取。 |

### 在线文档

- **腾讯文档**可直接使用[团队发布的远程 MCP](https://developer.cloud.tencent.com/mcp/server/11803)。从[授权页](https://docs.qq.com/open/auth/mcp.html) 获取个人令牌，放入 `Authorization` 请求头，端点为 `https://docs.qq.com/openapi/mcp`。可搜空间文件、读写智能文档和智能表格。接入时用 `tools/list` 核对可用工具，部分操作可能受 VIP 权限限制。
- **金山文档个人账号**可用 [kdocs-cli](https://github.com/kdocs-app/kdocs-skill/blob/master/SKILL.md) 搜索、读写和整理云文档。支持[浏览器授权或个人令牌](https://github.com/kdocs-app/kdocs-skill/blob/master/references/auth.md)。**WPS 365 企业账号**走[企业 CLI](https://github.com/wps365-open/cli) 或 [MCP 2.0](https://open.wps.cn/documents/app-integration-dev/mcp-server/use-guide)，后者需创建企业应用、申请权限并取得用户访问令牌。

## Google Workspace

Google 提供 [9 个正式开放的远程 MCP 服务](https://developers.google.com/workspace/guides/configure-mcp-servers)。本次逐个向官方 `/mcp/v1` 地址发送未登录的 `tools/list` 请求，9 个都返回 HTTP 200，共 101 个工具项。下表为当次返回的数据，工具名只列例子。工具清单公开，账号数据仍需授权。

| 服务 | 工具数 | 可用于个人助理的操作 |
| --- | ---: | --- |
| [Gmail](https://developers.google.com/workspace/gmail/api/reference/mcp) | 30 | `search_threads` 查往来，`get_message` 读邮件，`create_draft` 起草，`send_message` 发送 |
| [Calendar](https://developers.google.com/workspace/calendar/api/v3/reference/mcp) | 9 | `list_events` 查日程，`suggest_time` 找空档，`create_event` 约会 |
| Drive | 18 | `search_files` 找文件，`read_file_content` 读内容，`share_file` 分享 |
| Docs | 2 | `read_doc` 读文档，`update_doc` 修改 |
| Sheets | 9 | `get_values` 读单元格，`append_values` 追加行 |
| Slides | 4 | `read_presentation` 读演示稿，`update_presentation` 编辑 |
| Chat | 14 | `search_messages` 检索消息，`send_message` 发送 |
| Tasks | 12 | `list_tasks` 查待办，`create_task` 新建，`complete_task` 完成 |
| People | 3 | `search_contacts` 查联系人，`search_directory_people` 查组织目录 |

**上线前要区分账号授权、操作确认和后台订阅。**

- 个人验证可用 Google Cloud 的 Personal mode，仅限该账号。多人产品应配置自己的 AI Agent OAuth 客户端，按需申请权限和离线访问。发送 Chat 消息还要配置 Chat 应用。[官方配置步骤](https://developers.google.com/workspace/guides/configure-mcp-servers) 对外提供服务时，若使用受限范围并经服务端传输或存储相关数据，需评估应用验证和安全评估要求。[Gmail 权限分类](https://developers.google.com/workspace/gmail/api/auth/scopes)和[Drive 权限分类](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
- `/mcp/v1` 的敏感操作需要支持 Google 发起的表单确认。备用 `/mcp/v1self` 仍有写操作。该端点返回的 Gmail 清单包含建草稿、移入垃圾箱等操作，没有发送工具。People 仅支持 `/mcp/v1`。需另设只读工具白名单。[Google 审批说明](https://developers.google.com/workspace/guides/configure-mcp-servers#form-elicitation)
- 定时查日程可由服务器调度。收到新邮件就提醒需另接 [Gmail watch 与 Pub/Sub](https://developers.google.com/workspace/gmail/api/guides/push)，日程变更可用 [Calendar 通知频道](https://developers.google.com/workspace/calendar/api/guides/push)。两者都要管理订阅到期和续订。
- 扩展到 [Meet](https://docs.composio.dev/toolkits/googlemeet) 或 [Forms](https://docs.composio.dev/toolkits/googleforms) 可评估 Composio，前者有托管 OAuth，后者需自建 OAuth 应用。

## 其他国外服务

| 场景 | 现成方案 | 需要注意 |
| --- | --- | --- |
| Outlook、日历、OneDrive | 个人 Microsoft 账号可用 Graph 委托权限查[邮件](https://learn.microsoft.com/en-us/graph/api/user-list-messages?view=graph-rest-1.0)、[日历](https://learn.microsoft.com/en-us/graph/outlook-calendar-concept-overview)和[文件](https://learn.microsoft.com/en-us/graph/api/driveitem-list-children?view=graph-rest-1.0)。[Composio Outlook](https://docs.composio.dev/toolkits/outlook) 有托管 OAuth。 | 直接使用 Graph 需要封装接口。企业 Microsoft 365 可另评估 [Work IQ MCP](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/work-iq/mcp/overview)，使用 Entra ID，受租户策略约束。 |
| 笔记和个人待办 | [Notion MCP](https://developers.notion.com/guides/mcp/get-started-with-mcp) 检索和更新页面，[Todoist MCP](https://developer.todoist.com/api/v1/#tag/Todoist-MCP) 管理任务和项目。 | 两者都支持托管端点和交互式 OAuth，适合在首次登录后接入。 |
| 团队协作 | [Slack MCP](https://docs.slack.dev/ai/slack-mcp-server/) 搜频道和发消息，[Atlassian Rovo MCP](https://developer.atlassian.com/cloud/rovo-mcp/guides/getting-started/) 串联 Jira、Confluence 等。 | Slack 限内部应用或 Marketplace 应用。Atlassian 应核对组织允许的客户端和用户数据权限。 |

## 后续如何扩展到共享房间

1. **先接工作区 Agent 的工具入口。** 选用上文的 `pi-mcp`，或评估 [Mastra MCPClient](https://mastra.ai/docs/connections/mcp) 的按请求工具集。把厂商接口映射为少量经过审核的工具，同步更新[模型工具定义、令牌计数与结果结构](../apps/project-assistant/src/conversation-agent/mastra-model.ts)，保留[工具清单和调用回执校验](../apps/project-assistant/src/conversation-agent/secret-model-request.ts)。已有的 [execution-context MCP](../apps/project-assistant/src/http/execution-context-mcp.ts) 向执行端提供项目上下文，接外部服务还要引入客户端。
2. **按用户和外部账号绑定。** 沿用[个人凭据](../apps/project-assistant/src/cloud-secrets/README.md)的所有权与加密边界，新增 OAuth 回调、刷新、撤销及连接状态。现有沙箱会丢弃命令输出，查信要有专门的结果通道。只向发起人展示私人数据，先验证房间可见性和[云端记忆采集范围](../apps/project-assistant/README.md)，禁止将私人邮件自动写入共享记录。桌面和手机共用授权状态，无需绑定 Git 仓库或在线电脑。
3. **先验证只读，再允许写入。** 用测试账号在电脑离线时从手机问“今天有哪些会议，哪些邮件或 @我消息需要在会前处理”。检查来源链接、跨账号隔离、撤权后的访问和重启后的行为。发信、分享、邀请等动作单独预览并确认收件人和内容，超时后先核对结果，避免重复发送。复用[用户交互的所有权与过期机制](../apps/project-assistant/src/user-requests/README.md)，敏感值只走专用表单。

### 可以少写哪些代码

- **现有桌面代码**已有 [Google 六项服务及其权限](../../src/shared/google/google-scopes.ts)、[Composio 会话与账号绑定](../../src/main/composio/composio-api.ts) 和 [Bot 连接器](../../docs/site/content/docs/bots/connectors.mdx)。可复用字段和业务逻辑。桌面授权和轮询依赖主机，云端仍需独立授权和调度。
- **国内开源参考**可看腾讯云 [Octop 连接器目录](https://github.com/TencentCloud/Octop/blob/main/docs/connectors.md)。它展示了怎样统一接入[个人邮箱](https://github.com/TencentCloud/Octop/blob/main/src/octop/infra/connectors/gateway/adapters/qq_mail.py)、[钉钉](https://github.com/TencentCloud/Octop/blob/main/src/octop/infra/connectors/gateway/adapters/dingtalk_cli.py)和[企业微信](https://github.com/TencentCloud/Octop/blob/main/src/octop/infra/connectors/gateway/adapters/wecom_cli.py)。这些是 Python 项目中的适配器，迁入 TypeScript 服务需要改造。
- **国外服务覆盖**可查 [Composio 工具目录](https://docs.composio.dev/toolkits)。本次能查到 Gmail、Outlook、Notion、HubSpot、Dropbox 和 Lark 等，[Lark 需要自备 OAuth](https://docs.composio.dev/toolkits/lark)，国内飞书租户需另验。未找到 QQ 邮箱、钉钉或企微的同名专用条目。接入前逐项确认[谁管理 OAuth 应用](https://docs.composio.dev/docs/authentication/custom-app-vs-managed-app)以及凭据和业务数据经过哪些服务。

## 核验边界

调研时运行了本地 Pi 注册表，查询了上游包、官方文档、公开目录及 MCP 工具清单。飞书、腾讯文档、Notion、Todoist、Slack 的远程端点对未授权 `tools/list` 均返回 HTTP 401。首批实现已引入 Pi MCP、ImapFlow 和 Google 授权库，使用隔离数据库、模拟邮箱及模拟工具响应验证。没有访问真实个人账号、发送消息或验证生产环境。各项能力以实际账号授权、租户策略及部署网络为准。

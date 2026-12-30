# 结绳桌面工作台首版联调

`jiesheng/integration` 汇总三条功能分支。后续开发从这个集成点分出，避免重复拷贝公共文件。原主工作区的工作台改动已经包含在 Agent 分支中。

| 分支 | 负责范围 | 边界 |
| --- | --- | --- |
| `jiesheng/agent` | 会话输入、Agent 选择、工具调用、房间草稿 | 只保留当前登录会话的文字与选项。切换房间不继承本地执行授权 |
| `jiesheng/work` | `personal-work`、`PersonalWorkPage`、`openWorkTarget` | 查询待验收与返工，按事项键重新鉴权，定位到具体方案版本和提交 |
| `jiesheng/memory` | `visible-memory`、`OrganizationMemoryPage`、`openVisibleMemory` | 检索可见的当前正式背景，回查版本和条目来源，不写入对话 |

## 接口和导航

- 统一在 `project-assistant-contract` 声明输入输出，经过鉴权路由、共享客户端、桌面 IPC 和预加载桥。身份来自会话。旧服务探测失败时继续使用原有工作空间。
- `getWorkCapabilities` 返回 `personalWork`、`visibleMemory` 和可选的 `workActivity`。工作中心使用 `listMyWork` 和 `resolveWorkTarget`，组织记忆使用 `searchVisibleMemory`。分页游标只沿用原账号和筛选条件。
- `WorkspaceLinks`、`WorkspaceFilter` 和 `workspace-navigation` 统一管理入口、筛选和位置。切换顶层页面不卸载项目区域。首次有待办时进入「我的工作」，之后按账号恢复位置。异步跳转前检查 `captureWorkspacePage()`，重复点击同页不打断正在进行的读取。
- 原有验收对话框负责提交动作。搜索结果打开前再次校验正式背景，过期时刷新列表。进入来源后可通过侧栏返回原列表。

## A2 个人工作中心与站内风险提示

服务端默认关闭 A2。运行配置 `PROJECT_ASSISTANT_WORK_ACTIVITY` 控制试点账号和写入权限，见[联调记录与灰度步骤](jiesheng-work-a2-release.md)。

新版共享客户端为能力探测、清单和事项定位请求附带 `x-orca-work-activity: 1`。服务端返回 `workActivity` 能力后，桌面和手机显示「待我处理」「需要关注」「跟进中」「稍后」。未携带该请求头的客户端继续读取待验收和返工两类事项。项目筛选影响分组数量，导航数字始终只统计全部项目中未暂缓的待办，风险单独显示图标。

- 执行人或所有者在当前方案发起或撤回评审邀请。验收人按当前分工确定。评审决定或新版方案会关闭旧邀请。直接评审路径保留。
- 任务创建、开始、返工、提交、验收仍在方案页进行。派发回到原派发卡片。限时提问和凭据请求不可暂缓，手机提示到支持相应安全交互的桌面端处理。
- `updateMyWork` 核验当前事项键和个人修订号。已读和暂缓按账号保存，暂缓时间以设备本地时间选择，服务端按绝对时间恢复。个人操作不广播到项目。
- 运行失败只取当前尝试的最新确认失败。连续 5 分钟无法核实、派发恢复中、同一交付等待验收满 24 小时、同版连续两次退回分别给出依据。提醒不会自动重试、批准或派发。

## 联调和发布

按顺序应用迁移至 `052-personal-work.sql` 并重新执行 `grant:runtime`，再发布服务端与客户端。051 记录分工代次，052 增加个人状态、评审邀请、派发等待代次和运行观测字段。改派再改回会使旧事项键失效。

桌面截图使用模拟数据，运行 `ORCA_BACKGROUND_LAUNCH=1 pnpm fixtures:shot project-assistant/WorkspaceLinks --theme both`。权限验证使用两个领域各自的 PostgreSQL 用例。手机从结绳项目列表进入「我的工作」和「组织记忆」，复用同一共享客户端。历史版本检索、经验提审、模型分析和生成式问答留待后续开发。

# 结绳桌面工作台首版联调

`jiesheng/integration` 汇总三条功能分支。后续开发从这个集成点分出，避免重复拷贝公共文件。原主工作区的工作台改动已经包含在 Agent 分支中。

| 分支 | 负责范围 | 边界 |
| --- | --- | --- |
| `jiesheng/agent` | 会话输入、Agent 选择、工具调用、房间草稿 | 只保留当前登录会话的文字与选项。切换房间不继承本地执行授权 |
| `jiesheng/work` | `personal-work`、`PersonalWorkPage`、`openWorkTarget` | 查询待验收与返工，按事项键重新鉴权，定位到具体方案版本和提交 |
| `jiesheng/memory` | `visible-memory`、`OrganizationMemoryPage`、`openVisibleMemory` | 检索可见的当前正式背景，回查版本和条目来源，不写入对话 |

## 接口和导航

- 统一在 `project-assistant-contract` 声明输入输出，经过鉴权路由、共享客户端、桌面 IPC 和预加载桥。身份来自会话。旧服务探测失败时继续使用原有工作空间。
- `getWorkCapabilities` 返回 `personalWork` 和 `visibleMemory` 两个开关。工作中心使用 `listMyWork` 和 `resolveWorkTarget`，组织记忆使用 `searchVisibleMemory`。分页游标只沿用原账号和筛选条件。
- `WorkspaceLinks`、`WorkspaceFilter` 和 `workspace-navigation` 统一管理入口、筛选和位置。切换顶层页面不卸载项目区域。首次有待办时进入「我的工作」，之后按账号恢复位置。异步跳转前检查 `captureWorkspacePage()`，重复点击同页不打断正在进行的读取。
- 原有验收对话框负责提交动作。搜索结果打开前再次校验正式背景，过期时刷新列表。进入来源后可通过侧栏返回原列表。

## 联调和发布

先应用数据库迁移 `051-plan-role-generations.sql`，再部署集成服务。迁移为现有分工表增加代次字段和更新触发器。改派再改回会使旧事项键失效。

桌面截图使用模拟数据，运行 `ORCA_BACKGROUND_LAUNCH=1 pnpm fixtures:shot project-assistant/WorkspaceLinks --theme both`。权限验证使用两个领域各自的 PostgreSQL 用例。手机从结绳项目列表进入「我的工作」和「组织记忆」，复用同一共享客户端。历史版本检索、经验提审、主动提醒和生成式问答留待后续开发。

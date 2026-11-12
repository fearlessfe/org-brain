# 第四批项目助手并行开发

日期：2026-11-12。用户要求开多个子对话继续任务。本批从本地 `main` 的 `2a62eaf7f2` 启动。第三批已合入，验证范围及遗留项见[组合验证记录](../../project-assistant-evidence/parallel-batch-03-merge.md)。

## 已启动的会话

三个执行者已确认接手，分别使用独立 worktree。下表描述启动时的状态，不代表任务已交付。

| 任务 | 会话 | 分支 | 工作目录 |
| --- | --- | --- | --- |
| P08 聊天提取、候选确认与同轮背景注入 | `/root/recover_recent_task` | `project-assistant/p08-batch04` | `../orca-parallel/p08-batch04` |
| P13 CI、配置与发布准备 | `/root/inspect_recent_progress` | `project-assistant/p13-batch04` | `../orca-parallel/p13-batch04` |
| 真实服务联调与验收准备 | `/root/acceptance_batch04` | `project-assistant/acceptance-batch04` | `../orca-parallel/acceptance-batch04` |

工作目录相对于仓库根目录。会话名称沿用上下文恢复阶段的名称，任务已更新。

## 文件归属与交付

- P08 复用模型提取、背景事务、领取校验、取消与输入快照。负责 `project-context/` 新增实现、必要的 `generation/` 和 `backend-generation` 接点及测试。交回 `project-assistant-evidence/P08.md`。
- P13 负责 `cloud/infra/project-assistant/` 新增的业务发布预检、配置清单、迁移与回退准备及测试。交回 P13 证据。本轮不执行远程迁移、部署或重启。
- 验收会话负责独立的联调预检和验收测试文件，复用现有真实测试入口。交回 `project-assistant-evidence/batch-04-acceptance-readiness.md`，明确缺少配置和未执行项，不修改生产实现。
- 公共 contract、ports、HTTP 接口、迁移注册、manifest、lockfile 和 `.github/workflows/` 的改动先交主会话协调。已授权 P08 独占新增 `007-context-proposals.sql`、对应迁移注册、候选查询与确认路由及分页游标增量，其他会话不修改这些文件。执行者不抢改共享文件，不再派子代理。

P08 需先报告公共接口需求，再继续实施。P13 只推进不依赖 P08 的准备工作。P14 在后续同一个集成提交上验收，不能用本轮预检代替。

## 环境与验证边界

工作计划、实现方案与部署说明已复制到各 worktree，未复制凭据。执行者只在自己的 worktree 读取代码、编辑和运行测试，不共享依赖或编译输出。所有测试及应用启动设置 `ORCA_BACKGROUND_LAUNCH=1`。

创建工作区后本机可用磁盘约 5.2 GiB，安装及 PostgreSQL 测试前需复查空间。优先只安装所需 workspace 的依赖，数据库测试使用独立临时实例和单 worker，不减少用例内的并发校验。

上轮尚缺真实 Auth、模型、MemoryCore、Realtime 业务联调，语义召回和派生删除也未验收。此前 embedding 未配置，且缺少项目要求的 `$electron` 技能；本轮重新核查可用条件。缺少条件须记为未执行，不能用 fixture、构建或 DOM 测试代替真实验收。Electron 检查只允许隐藏 Playwright CDP，不使用 computer-use 或可见窗口。

本批启动时尚未合入新实现、push 或部署。各会话交回提交和验证证据后，再集中审核与组合验证。

## 本地集成结果

三个交付已合入本地 `main`，审查另修复 none 提取重试覆盖人工编辑的问题，增加迁移 008。后端 262 项、PostgreSQL 专项 133 项及桌面相关检查通过；真实 Auth、GLM 与 MemoryCore L0 复验结果另有证据。仍未部署，也未完成 P14。首次 Memory 派生清理未能确认，后续独立轮次清理通过。完整记录见[第四批合并与检查](../../project-assistant-evidence/parallel-batch-04-merge.md)。

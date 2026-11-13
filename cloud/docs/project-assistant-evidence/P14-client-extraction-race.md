# P14：提取期间的双客户端修改

日期：2026-11-13（Asia/Shanghai）。同一台 macOS 电脑上的两个隔离 profile、隐藏 Electron 客户端；Playwright CDP 操作真实独立开发服务、Auth、PostgreSQL、Realtime 和模型，保持 `ORCA_BACKGROUND_LAUNCH=1`。

## 实际客户端流程

`project-assistant-real-extraction-race.spec.ts` 创建背景 v1，第一客户端发送明确的“记住并替换”请求。等待界面进入 Preparing context，并通过真实 API 核对尝试为 extracting 后，第二客户端手动把背景改成不同范围，保存到 v2；保存完成后再次读取第一条尝试，确认它仍在 extracting。

本次实际结果：

1. 原背景为“寒松桌面”，第一条消息要求改成“青竹平板”；第二客户端手动保存“白鹭在线网页”。
2. 提取完成后，正式背景仍是 v2 的人工网页范围。旧提取结果成为一个 pending 候选，其 baseVersion 为 1，保留原消息 ID 和原条目 ID。
3. 第一客户端没有出现背景保存回执。实际助手答复明确说明尚无提交回执，并以人工最新网页背景为准，没有冒称平板范围已保存。
4. 从候选打开原消息后点击“接受为背景”，候选变为 conflicted，界面显示 Needs review，并引导复核当前背景；v2 没有改变。
5. 用户在背景页复核后手动保存 v3，继续保持网页范围；第二客户端通过现有实时更新看到 v3 的内容。候选仍保留冲突状态，未偷偷变成已接受。

这次没有修改产品逻辑，也没有让测试延迟或改写模型响应。重叠阶段由实际 turn 状态证明，旧依据由候选的 baseVersion 证明；不是只看到停止按钮就假定发生了提取冲突。

## 结果与证据

首次运行通过，39.4 秒，无自动重试。项目为 `Desktop extraction race 2b04112c`。

证据位于 `.audit/project-assistant-client-private/runs/a29584d13aba4f9e94276b201f2a8a98/`：

- `extraction-overlap.json`：人工保存前后的 extracting 状态及同一尝试。
- `stale-extraction.json`：正式背景 v2、原始候选和实际消息。
- `reviewed-context.json`：手动复核后的背景 v3 与 conflicted 候选。
- 两张实际截图、汇总 `verified-extraction.json` 和运行日志；已查看冲突提示截图。

测试账号已有超过一页的项目。本次将已有分页操作收敛到 `openAssistantProject`，通过“加载更多”找到项目，不假定测试项目在第一页。使用该函数的撤权恢复用例也完整通过，28.4 秒。两项合计 1.1 分钟，窗口均保持隐藏。

改动质量门禁通过，38 个桌面改动文件无新增问题；`git diff --check` 通过。全量 E2E 类型检查仍有其他模块既有错误，本次测试、分页函数及撤权用例没有类型错误。

## 边界

本记录补充 A06 的单条替换路径与用户复核操作。它不代表批量增删、删除后同 ID 再使用、所有自然语言表达或完整并发故障矩阵均已验证。完整 MVP 仍需完成其余验收项。

复验方式见[客户端操作说明](../../infra/project-assistant/client-validation.md)。

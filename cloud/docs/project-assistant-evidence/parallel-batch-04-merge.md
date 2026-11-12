# 第四批本地合并与最终检查

日期：2026-11-12。用户授权合并三个交付并执行最终检查。代码基线为 `61532cf32944c545eef0e78463b064415221e060`，后续提交只整理验证记录。所有改动已进入本地 `main`，没有 push、远程 PR 合并或部署。

## 合入与审查修复

- P08 `a09970b496` 合入为 `e000029bc3`，接通聊天提取、候选查询与确认、同轮背景保存和方案生成。
- P13 准备 `423b16ad65` 合入为 `1b71bd94f7`，验收预检 `dce71cdfde` 合入为 `16376785c2`。
- 审查实际复现了重试覆盖人工修改：首次提取 none、回答失败后，人工把背景改为网页；重试再次提取旧桌面指令，将背景从 v1 改成 v2。修复 `25b7de7fb9` 合入为 `34462efbb0`。none 也经原有 claim、租约与事务保存提取完成记录；修复后重试只提取一次，人工 v1 保持有效。
- 新增迁移 008 扩展原有 generation effects，007 原文不变，没有增加 wire 字段或 opcode。生产升级须显式应用完整 001–008 迁移后启动，服务启动不自动执行 DDL。
- 修正生命周期测试的 checksum 恢复：破坏和恢复同一 registry 版本，恢复后实际重新启动并停止服务，防止只断言版本号而遗漏错误 checksum。
- `268e935177` 将两个新增 Node 预检测试加入 cloud 原有 `pretest`，现有 Cloud Verify 的 `pnpm test` 会调用它们，没有修改工作流或 aggregate 条件。
- 真实模型探针取消独有的 512-token 流式预算，读取服务现有输出预算；流式结果记录终态。Memory 探针在写入前记录合成测试范围，并增加清理阶段和白名单摘要；保留原有归属校验，没有放宽删除条件。

## 主工作区验证

macOS arm64；cloud 使用 Node 24.22.3、pnpm 10.34.6，桌面使用现有 Node 26.11.1、pnpm 12.8.1。所有测试、探针及测试进程均设置 `ORCA_BACKGROUND_LAUNCH=1`。没有启动 Electron 窗口。

| 检查 | 实际结果 |
| --- | --- |
| cloud 服务 `build`、`typecheck` | 均退出 0 |
| cloud `pnpm test:project-assistant --maxWorkers=1 --no-file-parallelism` | 契约 9 项、服务 33 文件 262 项通过，无跳过 |
| cloud 服务 `test:postgres --maxWorkers=1 --no-file-parallelism` | 24 文件 133 项通过，无跳过 |
| cloud `pnpm pretest` | Node 测试 237 项、既有 runner 测试 16 项通过，共 253 项，无跳过；含新增预检 20 项 |
| Node 24 单独执行 release-preflight 与 acceptance-readiness 测试 | 20 项通过，格式整理后再次执行通过 |
| 根目录 `pnpm tc` | node、CLI、web 均通过 |
| 根目录项目助手 main、preload、renderer、store、导航及相关边界测试 | 21 文件 212 项通过，真实 Auth 默认跳过 1 项；该项随后单独启用并通过 |
| 根目录 `pnpm run build:electron-vite` | 通过；main、preload、renderer 构建成功，未将构建当作隐藏渲染验收 |
| 根目录 changed-code-quality，base `2a62eaf7f2` | 退出 0；本轮 JS/TS 均在 cloud，根 gate 按既有规则排除，不能作为 cloud lint 证据 |
| cloud 改动独立检查 | 24 个 JS/TS 文件使用仓库格式选项检查通过；Oxlint correctness、未使用变量及禁止 unchecked type assertion 检查通过；两个修改的真实探针语法检查通过 |
| 实际构建模块的离线发布预检 | 读取真实 `dist/config.js` 与迁移 registry 008，使用临时合成私有配置、备份和恢复证明，通过；未连接服务，不是实际恢复演练 |
| `git diff --check` | 通过 |

后端测试使用独立 loopback PostgreSQL 17 cluster、随机控制库与最小权限 runtime/migration 角色。覆盖空库、已有数据升级、007→008 保留已有候选和 effects、同轮方案快照、候选通知、取消、失租、撤权、保存失败与重试。实际模型 SDK 通过本地 HTTP fixture，不能作为真实模型业务全链路证据。最终遗留测试库 0、测试角色 0，cluster 已停止并删除。

## 真实服务验证

只使用合成项目数据及随机测试账号、记忆范围。模型凭据从已授权的本地 `.env` 读取；Auth 和 Memory 配置从已有服务器私有文件经 SSH 捕获到内存，只映射给测试子进程，没有写入日志或仓库。测试使用本轮自建 loopback 隧道，结束已停止。没有迁移共享数据库、修改共享配置或重启服务。

- 自有 Auth：注册、邮件确认、受保护 API、刷新、令牌拒绝、找回密码、退出均通过；测试账号与邮件已删除。见[真实 Auth 结果](batch-04-auth.json)。
- 桌面真实 Auth：显式设置 `ORCA_REAL_PROJECT_ASSISTANT_AUTH_TEST=1` 执行既有用例，1 项通过。此测试使用内存凭据存储，不验证系统钥匙串、OS 回调或 Electron。
- GLM-5.3 最终探针：3 场景各 3 次提取、2 次计数、2 次完整流式均通过，退出 0。见[最终模型结果](batch-04-model-final.jsonl)。这 9 次真实输出又送入 P08 生产分类器，明确决定 3 次 explicit，试探 3 次 proposal，未采纳建议为 2 次 proposal 和 1 次 none，未自动保存未确认内容。见[分类结果](batch-04-context-classification.jsonl)。没有据此宣称完整业务或纠错、删除语义均已验收。
- 第一次模型探针前三次提取通过，第四次请求没有收到响应，退出 1；具体传输原因未确认。第二次 9 次提取全部通过，但一个流式回答耗尽探针独有 512-token 上限，退出 1。随后探针改为读取服务的默认 8000-token 预算才完成最终验收。保留[首次失败](batch-04-model-initial.jsonl)与[预算失败](batch-04-model-budget-512.jsonl)，没有丢弃失败轮次。
- MemoryCore 当前 health `0.1.0`，embedding 为 false。首次 L0 传输、隔离、重复写入、丢响应对账、源记录删除通过，但 atomic 清理阶段失败，退出 1。原探针没有记录随机范围，不能安全回查该轮 atomic 数据；首次派生清理仍为未能确认，未按前缀或近似时间批删。见[首次记忆结果](batch-04-memory-initial.jsonl)。
- 增加阶段和范围诊断后再次运行 Memory 探针，L0 检查及清理全部通过，退出 0；该轮 query 返回 3 条 atomic，归属字段均存在且匹配，删除后为 0。见[最终记忆结果](batch-04-memory-final.jsonl)。因此不能把首次失败直接归因为缺字段，也不能把第二轮通过当作首次清理已完成。

## 仍未验收

本轮完成本地集成与上述检查，不是 P14 完整 MVP 验收。尚缺真实 MemoryCore 语义召回与派生来源删除契约、真实 Realtime 业务链、隐藏 Electron、双窗口、跨平台及完整真实用户流程。项目要求的 `$electron` 技能在本地技能目录中仍未找到，没有改用 computer-use 或显示窗口。

P13 本轮仅准备发布与回退预检；账号累计配额、费用封顶、完整错误监控、实际发布和业务备份恢复演练仍未完成。现有 Cloud Verify 尚未给项目助手 PostgreSQL 用例注入隔离控制库，普通 CI 服务测试可能跳过这些用例；本轮本地通过不等于 CI 已执行。没有修改 `pr.yml`，也没有声称远程 required checks 或 aggregate 已通过。

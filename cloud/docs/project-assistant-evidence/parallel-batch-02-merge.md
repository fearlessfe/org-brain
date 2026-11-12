# 第二批分支合并验证

日期：2026-11-12。按用户要求，将 P05、P06、P12 三个任务分支合并到本地 main；保留各分支提交历史，没有 push、远程 PR 合并或部署。合并前 main 为 `3399181a41`，三个分支之间没有内容冲突。

## 合入范围

| 分支 | 合入的分支头 | 内容 |
| --- | --- | --- |
| project-assistant/p05 | 6d788f5d3c | 持久化生成、租约、worker、HTTP/SSE、测试与证据 |
| project-assistant/p06 | 570314a9b7 | 上下文版本、快照、迁移、测试与证据 |
| project-assistant/p12 | 9585a157f4 | 通知日志、私有发布、桌面订阅、测试与证据 |

P11 分支仍位于 `9de1160758`，只含 main 已有的任务安排，没有新增实现可合入。

合并额外将 `realtime-subscription.test.ts` 注册到已有 Node runtime 网络测试列表，确保标准桌面测试命令使用与 Electron main 一致的 HTTP/WebSocket 运行时。未修改既有迁移 001、公共协议、依赖版本或 lockfile。

## 合并工作区验证

所有测试和进程启动均设置 `ORCA_BACKGROUND_LAUNCH=1`，未启动 Electron 窗口。

| 检查 | 结果 |
| --- | --- |
| 根目录 pnpm install --frozen-lockfile --ignore-scripts | 退出 0，刷新本地 file: 契约包，lockfile 不变 |
| cloud 服务 build / typecheck | Node 24.22.3，均退出 0 |
| cloud test:project-assistant | 契约 8 项、服务 176 项全部通过，无跳过 |
| 根目录 pnpm tc:node | 退出 0 |
| 根目录 pnpm test：project-assistant、桌面启动、契约消费、Node runtime 边界 | 39 passed、1 skipped，退出 0；skipped 为未启用的真实 Auth 用例 |
| ORCA_CODE_QUALITY_BASE=3399181a41 pnpm run check:code-quality:changed | 7 个根工作区 JS/TS 变更文件通过，无新规则例外；cloud 另以自身构建/类型检查验证 |
| git diff --check / git diff --cached --check | 均退出 0 |

服务测试使用本机独立随机 PostgreSQL cluster 和端口，通过原测试工厂创建独立 migration/runtime 角色；真实数据库用例已执行。结束后复查遗留任务数据库及角色均为 0，停止该 cluster 并删除临时目录。没有访问共享数据库或服务。桌面标准测试入口自动重建了本机 node-pty，之后测试通过；没有跳过原生运行时前置检查。

## 仍未完成的功能集成

这次是三个交付分支的代码合并和组合检查，不是 P14 或完整业务交付：正式 002–004 迁移注册、服务全局路由/配置/后台任务、P02/P05/P06/P12 生产事务钩子、桌面 startup realtimeUrl 和独立 Realtime 策略部署仍待接线。各测试套件按既有独立 fixture 应用需要的 SQL；本次未将它们冒充正式全局迁移/部署验证。

真实 Auth/GLM/Realtime 到完整业务、实际隐藏 Electron、Windows/Linux 和 P11 界面均未在本次运行。准确接入说明保留在各模块 README 与 P05/P06/P12 证据中。

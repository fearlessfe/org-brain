# P14 阻断项处理

本记录接续 [P14 总验收](P14.md)。本轮先处理验证环境与诊断，MVP 总验收仍未通过。

## 已完成的改进

- 安装 Vercel 官方 `electron` 技能到本机 `.codex/skills/electron`，手动读取并按仓库更严格的后台启动约束使用。来源：[官方技能](https://github.com/vercel-labs/agent-browser/blob/main/skill-data/electron/SKILL.md)。后续会话可发现该技能。
- 新增 `tests/e2e/project-assistant.spec.ts`，复用既有 `orca-app`、隔离 home/profile 和 e2e 构建。两个实际 Electron 用例通过：项目助手入口及账号表单切换；未配置业务服务时的持续错误及重试。DOM 断言、截图和 `BrowserWindow.isVisible()` 检查均通过，没有展示窗口。
- 上述用例使用合成客户端配置，不发送注册/登录请求；它解决“无法启动隐藏渲染验证”的问题，不代表真实业务全流程、系统钥匙串、OS 回调、双窗口或跨平台已通过。
- 新增 `real-model-diagnostics.mjs` 并接入真实业务探针。记录 extraction/count-tokens/answer、HTTP 状态、允许的 provider code、finish reason、用量与提取类别；保留原响应和原异常，不记录正文、配置、密钥或错误描述。六项行为测试通过，并注册到 cloud 原有 pretest。
- 验收预检更新 Electron 提示，继续保留完整业务链未验证的阻断，不因安装技能或两个入口测试通过而把 P14 标绿。

## 如何逐项解除阻断

| 顺序 | 工作                                                    | 退出证据                                                                                               | 当前状态                                                                                 |
| ---- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| 1    | 取得可用 embedding 配置                                 | 实际调用返回向量，模型和维度确定                                                                       | 已通过：Ark 模型 251215、1024 维；实际 MemoryCore embedding 类经兼容入口四次 200；见后文 |
| 2    | 在隔离 MemoryCore 环境验证语义契约，再修改 Orca adapter | 同义不同词查询召回正确来源；跨项目拒绝；embedding 失败返回明确降级；旧来源与派生记录删除后不再进入快照 | 尚未实现；不能只修改开关                                                                 |
| 3    | 在独立验收环境部署 Realtime 私有策略和业务服务          | 两客户端 private join、事务后发布、丢通知补读、断线恢复、退出及撤权后正文拒绝                          | 目前只有 fixture，仍需真实部署联调                                                       |
| 4    | 把真实 Auth/业务服务接入隐藏 Electron 用例              | 注册/登录、背景保存、新对话、方案修订、退出重开、账号切换、双窗口；实际 DOM、截图与 trace              | 技能和入口烟雾测试已补齐，完整流程未运行                                                 |
| 5    | 完成发布保障与三平台 CI                                 | 账号配额/费用上限、错误监控、隔离 PostgreSQL CI 无跳过；业务备份恢复读回项目/背景/方案；三平台结果     | 尚未完成，不拿本机结果替代                                                               |
| 6    | 真实项目人工审阅与同一候选版本总验收                    | A01–A20 全部退出条件、方案人工审阅、所有失败有解释                                                     | 最后执行                                                                                 |

## 记忆接口的实际限制

本轮通过 SSH 只读检查现有 `context-prod-tencent-memory` 的源码，没有读取或输出其模型机密、修改配置或重启容器。

`src/config.ts` 已有远程 embedding 配置（provider/baseUrl/apiKey/model/dimensions）。但 `src/gateway/v2-router.ts` 的 `handleConversationSearch` 将底层结果转换成 `{ messages }`，未返回 `executeConversationSearch` 的 `strategy`；底层搜索支持向关键词降级。因此健康检查显示 embedding enabled 也不能单独证明某次查询使用了向量。

解除方法是先在隔离镜像验证一个可观测的接口契约：返回实际策略及降级原因，且失败场景不能仍标为语义成功；适配器只在可核验结果上返回 semantic。旧服务缺字段时继续返回 unsupported/degraded，保留混合版本兼容。结果仍须经过现有账号、项目、来源、版本及绑定校验。随后补齐派生来源的删除/失效验证。不要把上游未知字段、关键词命中或健康检查当作这项验证的替代。

官方 [Embedding-3 文档](https://docs.bigmodel.cn/cn/guide/models/embedding/embedding-3) 确认使用 `https://open.bigmodel.cn/api/paas/v4/embeddings`；本轮仅发送合成文本。首次与单条复验均为 HTTP 429，复验返回 code 1113、无 Retry-After。这个结果只描述当前 embedding 调用；不能倒推前一轮聊天失败的原因，也不证明聊天模型额度相同。

## 未解释失败的处理边界

此前失败发生时没有足够日志，数据库又已按测试约定清理，无法补造历史原因。本轮增加可脱敏定位的观测；再次发生时应区分网络/超时、provider 错误、提取格式、未保存背景、事务失败，不以重复到成功消除失败记录。新诊断的行为测试通过，尚未重新跑真实模型完整业务链。

## 本轮验证

- `ORCA_BACKGROUND_LAUNCH=1 pnpm exec playwright test tests/e2e/project-assistant.spec.ts --config tests/playwright.config.ts --project electron-headless --workers=1`：2 项通过，e2e 模式重新构建，临时测试仓库清理成功。
- Node 内置测试：诊断 6 项 + 原验收预检 7 项，全通过，无跳过。
- changed-code-quality：新增 E2E 文件通过。cloud 目录由独立 Oxlint 和格式检查覆盖。
- `pnpm tc` 的 node/cli/web 检查全部完成，进程退出 0（执行会话 29450）。独立复核后将 numeric provider code 改为确切白名单，并补充未知数字不得记录的测试。

临时运行日志在 `/tmp/orca-blockers-electron.log`、`/tmp/orca-blockers-quality.log`，诊断与决策记录在 `.audit/project-assistant-blockers.tsv`。这些路径为本机证据，没有部署或远端 CI 完成声明。

## 复核注意

使用可用的另一模型 gpt-6.1-terra 复核；本会话未提供其他模型家族。复核提醒已采纳：入口测试不包含重启，根质量检查只覆盖 E2E 文件，provider code 必须使用确切白名单。成功 HTTP 200 的 SSE 正文仍不由诊断器解析，因此流中错误的具体上游原因仍可能不可见；B1 历史原因保持 INCONCLUSIVE，B2b 完整桌面流程保持未验证。两次 embedding 429 中只有第二次记录了 1113。

完整 cloud `pnpm pretest` 已在 Node 24 下执行并退出 0，包含新增诊断测试；根类型检查、E2E、格式与定向 lint 均通过。

## Ark embedding 后续处理（2026-11-13）

用户授权使用本机 `.env` 第二行的 Ark key。单条直接请求 HTTP 200，获得有效 1024 维向量，解除“没有可用 embedding 凭据”的阻断。之前 BigModel 的 429 记录保留，不再作为当前接入的前置依赖。

新增 [Ark 兼容入口](../../infra/project-assistant/ark-embedding-bridge.md)，固定 `doubao-embedding-vision-251215`、1024 维和检索指令，每个独立文本分别请求 Ark，然后恢复 OpenAI 批量返回格式。只读提取现有 MemoryCore 容器中的实际 `OpenAIEmbeddingService` 类，在本地通过该入口运行三条批处理和一次查询：四次 HTTP 200，向量维度、归一化以及一个中英文合成检索排序样例通过。[脱敏证据](P14-ark-embedding.json) 包含来源文件 SHA256，不含密钥、输入正文或向量。

九项行为测试通过，覆盖独立向量及顺序、鉴权与格式拒绝、异常向量、限流、整批失败、超时取消和慢请求体释放并发槽位；已加入 cloud pretest。独立复核发现慢请求体未接入超时的问题，本轮已修复并补真实 HTTP 用例。接口仅监听回环地址，容器需共享网络命名空间或采用受保护传输，不能将本地测试当成部署验证。

共享 MemoryCore 未改配置或重启，Orca semantic 保护未打开。完整 A18/A19 仍须通过实际存储/检索策略、来源、隔离、降级和删除链路验证；MVP 总验收结论仍为未通过。

本轮 Node 26 下完整 `cloud pnpm pretest` 退出 0：252 项脚本测试及 16 项 runner 测试全部通过，无跳过。新入口的定向 Oxlint、格式检查和 `git diff --check` 通过。本轮没有修改 TypeScript 或 UI，未重复运行桌面和类型检查。

## 当前 MVP 业务验收（2026-11-13）

已按用户要求直接使用正在开发的 MVP，运行真实 Auth、模型和隔离业务数据库，并由代理审阅实际方案。结论仍未通过：三轮中两轮完成技术流程，第三轮修订失败；五份正式方案四份不通过、一份条件通过。完整 A01–A20 基线已补入正式背景，但纠正性运行在方案生成前遭遇连接重置。无需用户另提供业务案例。详见[完整报告与失败记录](P14-current-mvp-business.md)。本节更新前文“最后执行”和“尚未重新跑”的历史状态，不改变未验证链路的门槛。

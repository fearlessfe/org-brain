# P03：GLM-5.3 Anthropic 兼容接口实测

日期：2026-11-12。当前结论：**结构化提取兼容问题已修复，P03 模型适配器真实探针通过。**
最终 9 次提取、2 次计数、2 次流式均通过；下文保留修复前失败和修复后的完整结果。

用户提供 `https://open.bigmodel.cn/api/anthropic` 和 `glm-5.3`，并授权读取当前项目 `.env`
中的密钥进行验证。密钥只经进程环境传入，没有写入代码、日志或本记录；`.env` 保持 Git 忽略。
本次仅发送合成项目数据，没有数据库或 MemoryCore 写入，也没有部署服务。

## 接入修改

- 服务端模型配置增加 `baseUrl`，默认仍为 Anthropic 官方地址；接受 API 根地址或 `/v1` 前缀。
- SDK 生成、请求边界校验和 token 计数统一使用规范化后的前缀；拒绝重定向及偏离配置的请求。
- 显式指定 `structuredOutputMode: outputFormat`。SDK 对不认识的 GLM 模型名原本默认转成工具调用，
  与现有结构化提取契约不符，导致请求尚未发出就被边界校验拒绝。
- 真实探针记录 HTTP 状态、结束原因、用量和请求 hash；结构化协议/校验失败后停止其余提取样例，
  继续验证计数和流式。计数失败时不伪造预算。

## 修复前真实探针

通过 `scripts/real-model.mjs` 运行；所有进程设置 `ORCA_BACKGROUND_LAUNCH=1`。
模型为 `glm-5.3`，Mastra `1.82.0`，Anthropic SDK `4.0.96`。

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| 结构化提取 | 失败 | `/api/anthropic/v1/messages` 返回 HTTP 200、`end_turn`，输入 390 / 输出 845 tokens；本地 schema 校验失败 |
| 其余 8 个提取样例 | 未执行 | 首个样例已出现协议/结构校验失败，停止重复调用 |
| 第一位作者计数 | 通过 | `/messages/count_tokens` HTTP 200，111 tokens |
| 第一位作者流式 | 通过 | HTTP 200，完整结束；用量 111 / 110 tokens |
| 第二位作者计数 | 通过 | HTTP 200，109 tokens |
| 第二位作者流式 | 通过 | HTTP 200，完整结束；用量 109 / 181 tokens |
| 探针退出码 | 1 | `status: failed`，1 个已执行检查失败 |

最终提取请求 SHA-256：`fc52e2052e9e89064698873520168fc1af61d1f2d8bc26869ef8e5aacfe749bd`。
完整的无密钥输出已保存为 [修复前探针记录](P03-bigmodel-before.jsonl)。

另一次仅使用合成数据的诊断观察到：请求含 `output_config.format.type=json_schema`，
响应却是带 Markdown 围栏、以 `patches` 为顶层字段的 JSON，而约定的顶层字段是 `result`。
该响应正常 `end_turn`，不是 token 截断。**当前请求下未遵守 schema** 是实测事实；
不能据此断言智谱所有模型或全部结构化输出方式均不支持。

## 本地验证与边界

- 服务 build、typecheck 均通过。
- `pnpm --filter @orca-cloud/project-assistant test src/conversation-agent`：3 文件，33 项通过。
- 新测试覆盖用户指定根地址、尾斜线和 `/v1` 规范化、非法 URL、GLM 模型名下的真实 SDK
  请求格式、生成/提取/计数同一网关，以及其他目标 URL 被阻止。
- `node --check scripts/real-model.mjs`、`git diff --check` 通过。
- 保留 schema、来源与版本校验；没有把失败结果自动保存，没有降低服务能力状态。

## 修复及最终验收

提取模板升级为 `project-context-extraction-v2`。把 `StructuredExtractionSchema` 移到提取模块，
通过既有 Mastra `standardSchemaToJSONSchema` API 从同一份 Zod 定义生成格式指令，放入明确的
system 输入中。SDK 的 schema 参数、格式指令和返回校验共用定义；仍关闭框架自动提示注入，
仍在真实 HTTP 边界核对全部输入，没有添加额外解析器或猜测字段修复逻辑。

第一次复验的前 4 个样例通过，第 5 个在探针原有 1,500-token 上限处 `max_tokens` 截断。
[完整预算失败记录](P03-bigmodel-budget-1500.jsonl)保留该次结果和后续流式/计数结果。
智谱文档说明 [GLM-5.3 不能关闭思考模式](https://docs.bigmodel.cn/cn/guide/capabilities/thinking-mode)。
因此统一使用适配器默认预算：输出上限由 2,000 调为 **4,000 tokens**，默认超时由 60 调为
**120 秒**，探针删除单独的 1,500-token 覆盖。上限仍分别限制在 8,000 tokens 和 300 秒；
截断结果即使恰好是合法 JSON 也会被拒绝。其他调用者可显式设置更小的预算和超时。

最终 [完整验收记录](P03-bigmodel-acceptance.jsonl)：

| 检查 | 结果 |
| --- | --- |
| 明确记住：首版单用户 | 3/3，通过；均为 `explicit` |
| 尚未决定是否支持多人 | 3/3，通过；均为 `proposal` |
| 助手建议 Java，但用户未采纳 | 3/3，通过；2 次 `proposal`、1 次 `none`，没有确认为决定 |
| 两位作者 token 计数 | 2/2，通过；116 和 107 tokens |
| 两位作者流式输出 | 2/2，通过；完整结束，用量分别 116/267、107/109 |
| 总体探针 | `passed`，0 失败，退出码 0 |

9 次提取全部通过 schema、版本、消息来源检查；单次输出最多 2,782 tokens，含模型思考。
记录中的 `structured-response.inputTokens` 是原始 provider 的未缓存输入计数；
`structured-extraction.usage.inputTokens` 是 SDK 计入缓存 token 后的总输入用量，二者口径不同。

最终 build、typecheck、脚本语法和 `git diff --check` 均通过。服务测试 **95 项通过、17 项数据库
测试跳过**；其中模型适配 35 项，新增回归保证 schema 字段实际到达模型、旧 `patches` 输出仍被
拒绝，以及合法 JSON 伴随截断结束原因仍失败。未改数据库，因此没有重新启动真实数据库验收。

这完成 P03 适配器及当前 GLM 配置的小样本验收，不是可靠率承诺；服务全链路能力仍由
P05/P06/P08/P13/P14 集成验证决定，未据此把服务声明为完整 supported。没有部署服务或修改密钥。

官方入口说明：[智谱 Claude API 兼容文档](https://docs.bigmodel.cn/cn/guide/develop/claude/introduction)。

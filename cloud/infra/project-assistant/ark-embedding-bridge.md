# Ark embedding 接入

`cloud/apps/project-assistant/scripts/ark-embedding-bridge.mjs` 将 MemoryCore 的 OpenAI 文本 embedding 请求转换为 Ark 多模态接口的纯文本请求。固定使用 `doubao-embedding-vision-251215`、1024 维、float 格式和同一条检索指令。每个文本独立请求，按原始索引返回，避免把整批记忆融合成一个向量。

初始桥接验证见 [P14 Ark 证据](../../docs/project-assistant-evidence/P14-ark-embedding.json)：从现有共享容器只读取得的 `OpenAIEmbeddingService` 类，在本地通过桥接服务调用真实 Ark；三条文本批处理、一次查询共四次 HTTP 200。后续已在[独立验证扩展](memory-core/README.md)中完成真实向量存储、跨语言检索、范围隔离、断线降级、重启和删除检查，并接入客户端的正式背景流程；共享实例仍未改配置。这不覆盖未确认讨论或派生记忆。

## 启动与配置

需要 Node 24–26 和已安装的 project-assistant 依赖。在受保护的外部环境文件配置以下变量，文件权限设为 0600；不要把实际密钥写入仓库：

```dotenv
ARK_EMBEDDING_API_KEY=<Ark 服务端密钥>
ARK_EMBEDDING_BRIDGE_KEY=<单独生成的随机服务间密钥，至少16字符>
ARK_EMBEDDING_BRIDGE_PORT=18905
```

```sh
ORCA_BACKGROUND_LAUNCH=1 node --env-file=/secure/path/ark-embedding.env \
  cloud/apps/project-assistant/scripts/ark-embedding-bridge.mjs
```

用户本机 `.env` 的第二行原始 key 仅用于本次探测；它不是上述 dotenv 配置格式。入口不自动读取该文件。

服务固定监听 `127.0.0.1`，只接受带桥接密钥的 `POST /embeddings`。MemoryCore 必须与它处于同一网络命名空间；单独 Docker 容器的 localhost 不能访问宿主机。跨主机需经过受保护的隧道或认证 TLS 入口，不要直接改为公网明文监听。当前独立开发实例让 MemoryCore 和桥接容器共享业务 API 的网络命名空间，已实际验证。

在独立验收 MemoryCore 的 embedding 配置中指定以下值（密钥替换由部署工具完成）：

```yaml
embedding:
  enabled: true
  provider: openai
  baseUrl: http://127.0.0.1:18905
  apiKey: <桥接密钥，与 ARK_EMBEDDING_BRIDGE_KEY 相同>
  model: doubao-embedding-vision-251215
  dimensions: 1024
  sendDimensions: true
  timeoutMs: 60000
```

Ark key 只交给桥接服务，MemoryCore 使用独立桥接 key。从旧模型、维度或检索指令切换时，需使用独立向量索引并重新生成已有文本向量；不能混用不同向量空间。该配置示例尚未在共享服务应用。

## 边界与验证

- 文本可为单条字符串或最多 256 条字符串，每条最多 8192 字符；不接受图片、token 数组、base64 输出或动态模型/维度。
- 同时最多接收两批请求，每批最多四个 Ark 请求；整批期限 55 秒。大批量可能超时，调用端应拆成小批，不返回部分成功向量。
- 无效向量、上游失败、断线及超时均终止该批；不会生成占位向量。401、429、502、504 等由调用端处理。MemoryCore 现有重试策略仍可能重复计费。
- 错误只返回固定代码，不转发 Ark 响应正文、输入或 key；启动日志只有端口、模型和维度。
- 未显式配置验证协议时，语义模式继续保持 unsupported；启用后每次索引和检索仍须提供实际向量证明。现有 L0 正式背景验证不代表未确认讨论、派生摘要或完整 A18/A19 已通过。

```sh
ORCA_BACKGROUND_LAUNCH=1 node --test \
  cloud/apps/project-assistant/scripts/ark-embedding-bridge.test.mjs
```

官方协议：[Ark 向量化](https://docs.volcengine.com/docs/ark/vectorization?lang=zh)。当前只适配其 dense 单向量文本路径。

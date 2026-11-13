# P14 客户端网络恢复验证

日期：2026-11-13（Asia/Shanghai）。接续[正式背景语义记忆验证](P14-client-memory.md)。使用同一独立开发服务、真实 Auth、PostgreSQL 与私有 Realtime；故障只施加于本次测试客户端的 loopback TCP 代理，不停止共享隧道或服务。

## 背景编辑与同步

`tests/e2e/project-assistant-real-network.spec.ts` 的两项隐藏 Electron 检查通过，合计 2.8 分钟：

- reset：直接关闭已有连接并拒绝新连接，17.5 秒完成。
- silent：已有连接停止传输，新连接保持无响应，2.5 分钟完成。

两项都从客户端界面创建项目和背景 v1，断网后提交草稿并等待错误；草稿保持可编辑，另一客户端仍读取 v1。另一客户端保存 v2 后，故障客户端点击“Refresh and reconnect updates”，读取 v2 且保留本地草稿。直接保存被版本冲突拒绝；用户明确选择以最新版本为基础后保存为 v3，另一客户端在八秒内自动同步。

成功证据目录：`.audit/project-assistant-client-private/runs/bab878fa4a2b490b98f7b13df59cf883/`。包含断线及恢复截图；已查看 silent 恢复截图。所有窗口均断言不可见。代理不记录流量或凭据。

首轮代理配置只重写了 Realtime 地址，没有同时重写 Auth 地址，违反客户端的同源配置约束，两个用例都未到达登录表单。证据目录 `6a0ff85b7ecc4086950b39ea239c4d00` 保留。修正测试夹具后才得到上述通过结果；这不是业务登录故障，也不是首轮无失败。

## 回答流的静默断线

`project-assistant-real-stream-network.spec.ts` 首次运行中，reset 用例通过（44.6 秒），silent 用例在 150 秒内始终未显示“Reconnect without regenerating”，因此失败。两项均在真实模型处于 streaming 状态时切断连接；没有把未开始的请求当作流中断。失败运行目录为 `6a8ebcbc5bee49de87b2ae227f4a8fba`。

原因是 HTTP 连接建立后已清除请求期限，而 SSE 的 `reader.read()` 没有独立的空闲期限。静默连接不返回数据，也不触发断开事件，原实现会一直等待。修复在连续 30 秒没有收到数据时取消该读取，复用既有重试流程和数据库事件游标重新连接；重试仍不可达时展示恢复按钮。没有取消服务端生成或提交新请求，也没有新增 wire 字段。慢模型和静默连接都只触发重新读取，不能被据此判为已退出。

修复后重建 Electron，四项真实流程通过，合计 5.2 分钟：reset 回答流恢复 46.3 秒，silent 恢复 2.3 分钟，普通方案生成/修订/采纳 2.0 分钟，应用重启 5.5 秒。两项断网用例均核对同一 turn ID、同一 attempt ID、attempt number 仍为 1，完成后只有一条用户消息与一条助手回答；下一条未发送的草稿仍在。没有失败后的模型重试。证据目录 `8858abb074794c37b86841d987b796da`；已查看 silent 恢复截图。该截图中回答已恢复，但项目通知仍有自己的重连提示：两条连接分别恢复，不能把“回答已恢复”描述为所有订阅均恢复。

最初 `info.attach({body})` 的 JSON 只交给 reporter，而本仓库使用 list reporter，不会落盘。因此前两份成功报告中的 ID 断言已执行，但没有独立 JSON 文件；后续夹具改为先写入每次运行目录，再附加文件，避免证据随测试进程消失。

最终四项网络专项在一次运行中全部通过，5.7 分钟，证据目录为 `.audit/project-assistant-client-private/runs/d23b28a3979d4b659a907b28fb0712d4/`。背景 reset/silent 分别为 18.3 秒/2.5 分钟；回答流 reset/silent 分别为 33.7 秒/2.3 分钟。该目录实际保留八张截图、四份 `network-proxy-events.json`、两份 `same-generation.json` 及完整 `command.log`。已重新读取 JSON 核对四次切断/恢复、两个相同 turn/attempt ID 和次数 1，并查看 silent 断线截图中的错误、重连按钮及保留草稿。可从客户端打开 `Desktop stream silent b56cf5a9` 查看本次保留的真实回答。

## 代码检查

17 项 SSE/客户端单元测试通过，包括真实静默 HTTP 连接在 30 秒后被关闭、携带原游标重连且不重复投递。`pnpm tc:node`、Electron e2e 构建及增量代码检查通过。全量 `typecheck:e2e` 返回 312 项错误，本次相关文件没有报错；该项目已有未纳入门禁的 e2e 类型问题，本次不宣称全量 e2e typecheck 通过。开发入口 `--check` 确认业务 API 和账号服务仍可达。

## 范围

此项证明当前 macOS 开发构建的背景草稿、冲突处理及断线补读。它不证明 Windows/Linux、真实系统钥匙串、OS 邮件回调、成员撤权展示，或完整 A18/A19/A20。原始讨论与派生记忆仍见前一份记录中的缺口。

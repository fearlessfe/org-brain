# 最新消息分页兼容验证

2026-11-12。实现提交 `aa41c3e435c628675054aeab3ef7588cc72f7f95`。

`listMessages` 增加可选 `direction: 'latest'`。首请求返回最近 limit 条，items 始终按时间升序；nextCursor 用于向更早记录继续翻页，必须携带同一 direction。省略 direction 完全保留既有升序分页及旧游标。latest 使用独立 cursor scope，跨方向/会话/账号的游标不能混用。输出对象和消息结构不变。

新客户端连接旧服务时，未知字段会被旧严格 schema 拒绝为 invalid-input，因此 P11 在首次探测失败时回退旧输入和分页；不能把旧后端自动当成 latest 支持。旧客户端连接新服务无需改动。

Node 24.22.3、PostgreSQL 17.11，所有测试使用 ORCA_BACKGROUND_LAUNCH=1。独立随机 cluster/端口、P02 随机数据库与 runtime 角色：

- 契约：9 项全部通过；旧输入 parse 结果没有新增默认字段，未知方向拒绝。
- 新增真实数据库 3 项：105 条消息单次请求得到最新 100 条；继续分页得到早期 5 条；新消息不插入已冻结分页；刷新得到新消息；旧分页顺序/upper 边界保持；跨方向、会话和账号拒绝；单页不返回多余游标。
- 全服务：215 项全部通过，无 skipped。服务 typecheck 通过；格式及 git diff --check 通过。
- cluster 停止并删除，未访问共享服务或修改全局注册、manifest、lockfile、test-support。

这是 API/数据库契约验证；P11 renderer 的窗口合并和旧后端降级由对应会话独立交付。

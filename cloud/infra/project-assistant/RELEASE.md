# 准备项目助手业务服务发布

本文件面向开发服务器的发布负责人。复用现有 Auth、PostgreSQL、Realtime 和 Mailpit，记忆统一使用独立的 TencentDB-Agent-Memory Core/Hub/Proxy。本轮只交付离线预检与操作步骤，没有发布或执行共享数据库迁移。正式发布仍等待 P08、真实业务链、配额和 CI 验收。

## 准备可回退版本

1. 为候选和当前版本各保留一个不可变发行目录，记录完整 Git SHA、Node 版本、pnpm 版本和依赖锁文件 SHA-256。首次发布明确记录当前没有业务服务。目录包含完整 cloud workspace、独立依赖、业务服务 `dist/`、SQL 及 contract 构建产物。不要只复制 `dist/`。
2. 在候选发行目录的 `cloud/` 执行 frozen install、contract/service build、typecheck 和服务测试。使用 `cloud/package.json` 的 `packageManager` 指定的 pnpm 版本，Node 版本跟随 [cloud-verify](../../../.github/workflows/cloud-verify.yml)。不要重用桌面 workspace 的依赖或构建结果。
3. 在隔离库执行真实 PostgreSQL 测试并确认无 skipped。测试入口只接受 `project_assistant_p02_*` 控制库，不能传入现有业务库。
4. 保存当前服务进程管理配置和运行配置。将运行配置、迁移配置分别放入权限 0600 的文件，参照 [配置清单](release-configuration.md)。预检仅解析指定文件，不继承当前 shell 的其他业务配置。
5. 由唯一部署负责人执行现有 `backup.py`，保存本次 `.dump` 的 SHA-256。它当前备份 `postgres` 数据库；若业务 URL 不是这个数据库，先扩展对应备份和恢复流程，不能沿用这份证明。
6. 在独立数据库恢复本次备份。使用既有 `verify-backup.py` 的隔离恢复流程，并补读真实项目、背景及方案版本，确认作者、来源、版本和权限。原验证脚本只验证基础设施标记，不能直接填写业务恢复成功。
7. 为同一备份建立权限 0600 的恢复证明 JSON。时间、摘要及结果由实际恢复结果填写，不填写凭据或正文。

恢复证明格式：

```json
{
  "backupSha256": "<本次dump的64位小写SHA-256>",
  "restoredAt": "<恢复完成的UTC ISO时间>",
  "schemaVersion": 6,
  "result": "passed",
  "projectRead": true,
  "contextRead": true,
  "planRead": true
}
```

首次发布使用 `schemaVersion: 0`，以 `businessSchemaAbsent: true` 代替三个业务读回字段。仅在恢复库中确认业务 schema 不存在时使用此证明。已有业务 schema 而尚未上线服务的情况需先建立真实基线，不能使用首次发布分支。

## 运行离线预检

从仓库根目录执行，路径替换为部署负责人准备的受控文件：

```sh
ORCA_BACKGROUND_LAUNCH=1 node cloud/infra/project-assistant/release-preflight.mjs \
  --candidate /releases/candidate/cloud/apps/project-assistant \
  --previous /releases/current/cloud/apps/project-assistant \
  --runtime-env /secure/runtime.env \
  --migration-env /secure/migration.env \
  --backup /secure/before-release.dump \
  --restore-evidence /secure/restore-evidence.json
```

首次发布以 `--initial-release` 代替 `--previous`。两者必须且只能提供一个。Windows 使用原生路径和单行命令；Windows 文件权限由发布负责人核对 ACL，脚本不把 Unix mode 当作 ACL 验证。

预检导入可信候选编译产物的现有配置解析器及迁移注册表，复用生产规则，不另写配置校验。它不导入 `index.js` 或 `migrate.js`，不调用数据库、启动服务、SSH 或部署命令。编译产物自身必须来自已审核的发行目录。

检查包括：开发监听地址为 loopback、业务及模型/记忆/发布器配置齐全、迁移 URL 不进入运行配置、两个数据库 URL 指向同一目标而角色不同、SQL 与注册 checksum 一致、迁移历史未改写，并输出候选版本要求的全部业务表/视图及相对上一版新增需授权的对象（`runtimeGrants`）。备份必须非空、权限私有且在 24 小时内，恢复证明必须在备份之后并匹配其 SHA-256。升级时校验旧注册表是新注册表前缀；首次发布不能检查现场台账，需部署负责人核实为空。

默认离线模式不连接数据库，成功输出事件 `project_assistant_release_prepared`（`runtimeGrants.verified: false`）。完成迁移与 `grant:runtime` 后，可附加 `--verify-runtime-grants` 以 runtime 连接核验现场迁移台账及全部候选表、视图和序列的最小权限（成功输出 `scope: "runtime-grants-verified-preflight"` 与 `runtimeGrants.verified: true`）。失败输出固定 `project_assistant_release_preflight_failed` 并退出 1，不输出底层错误、配置内容或路径。恢复证明是操作记录，脚本不能代替恢复演练，也不证明真实模型、语义记忆或 Realtime 策略可用。

## 在发布窗口执行

以下步骤仅由部署负责人在确认完整业务链和发布门槛通过后执行。本轮没有执行这些步骤。

1. 核对现场版本、发行 SHA、数据库目标、已应用迁移及备份证明。旧服务的正式迁移注册必须与现场台账相符。
2. 停止接收业务写入，等待当前 turn 停止并释放领取。若无法确认 worker 已停止，保持不可写并排查，不以 SSH 断连判定退出。停止服务通过其现有 SIGTERM 生命周期，不停止共享数据库或容器。
3. 在候选的 `cloud/` 使用只包含 migration URL 的受控进程环境执行现有显式迁移命令，并立即使用幂等授权入口同步全部新旧表、视图和序列的 runtime 权限。不要在运行服务环境中放 migration/admin 凭据。
4. 运行带 `--verify-runtime-grants` 的 `release-preflight.mjs`，核验迁移版本、名称、checksum 及候选全部表/视图/序列的 runtime 最小权限。不得授予 owner、BYPASSRLS、superuser、DELETE 或管理角色。
5. 使用候选目录和 runtime 配置启动业务服务，监听 `127.0.0.1:4319`。先配置 SSH 隧道，保持现有基础设施 loopback 端口；按官方链路说明连接私有 Core/Hub/Proxy，并保留基础设施访问边界。
6. 检查真实受保护业务动作、跨账号拒绝、背景保存、生成与停止、方案版本和通知补读。`/healthz` 仅证明进程存活。单独部署并验证 Realtime 私有频道授权，业务 SQL 不包含这项策略。
7. 完成单人主流程和隔离故障验证后开放写入。记录确切提交、配置摘要、迁移记录、恢复与业务结果。未验证项目明确记录未执行。

显式迁移与幂等 runtime 授权入口在候选目录 `cloud/`：

```sh
ORCA_BACKGROUND_LAUNCH=1 pnpm --filter @orca-cloud/project-assistant migrate
ORCA_BACKGROUND_LAUNCH=1 pnpm --filter @orca-cloud/project-assistant grant:runtime
```

该命令会先构建。runtime 和 migration URL 均通过受控环境注入，不写在命令参数中。长期进程管理及打包镜像配置等待集成负责人选择，不能把本文件当作已部署的 systemd 或容器服务。

## 回退业务服务

若问题仅影响个人工作中心 A2，可先按[灰度与停用步骤](../../docs/jiesheng-work-a2-release.md)关闭新功能，保留 052 结构和原有待办。需要更换服务版本时再执行以下流程。

1. 关闭业务写入，停止候选服务并核实其 worker 已退出。
2. 若新旧迁移注册完全一致，恢复原运行配置和旧发行目录，核验启动及受保护业务动作后再开放写入。
3. 若迁移版本发生变化，先在隔离库恢复本次备份并复核旧版本启动。运行时校验自身认识的迁移前缀和权限，允许追加迁移。旧进程能启动只证明通过启动校验。仍按预检给出的恢复方案核对数据、触发器和写入兼容性。
4. 由部署负责人决定是否恢复共享 `postgres` 数据库。该库也包含 Auth 和 Realtime 数据，整库恢复会影响本次备份之后的其他写入。记录损失窗口及停写范围，在作出明确恢复决定前保持业务停写。
5. 在确认的恢复窗口完成恢复和旧版核验。不得删除卷、手工删迁移台账、改写历史 checksum 或通过管理员运行旧服务来绕过检查。首次发布失败恢复备份后移除业务候选进程。

## 接入 CI 与发布门槛

预检逻辑的独立行为测试不依赖数据库或第三方包：

```sh
ORCA_BACKGROUND_LAUNCH=1 node --test cloud/infra/project-assistant/release-preflight.test.mjs
```

集成负责人应把该命令及 contract/service build、typecheck、普通测试、隔离 PostgreSQL 测试接入现有 PR workflow。路径至少覆盖服务、contract、此基础设施目录、cloud lockfile 和相关测试脚本。保留完整 `pr.yml` 的 aggregate gate 失败传播，并避免与其他 workflow 使用相同 required check 名称。此分支没有改 `.github/workflows/`，也没有 CI 运行结果。

发布还需要 P08 同轮提取与方案联调、真实 Auth/GLM/MemoryCore/Realtime 主流程、语义召回及派生删除、账号用量与请求速率限额、错误监控、业务恢复演练、三平台检查及隐藏 Electron 验收。当前预检不宣称具备上述能力。真实邮件、公开 HTTPS 和异机备份仍按既有开发范围另列。

## 官方记忆链路的候选发布检查

候选包含 migration 017–020；020 停止自定义记忆生产者并创建标准身份映射。先停止旧版业务和记忆 worker，再应用迁移，避免旧写入者同时运行。历史迁移校验和保持不变。

默认 `compose.yaml` 包含官方 Core/Hub/Proxy。三个服务直接使用发布镜像和原有入口，不构建、不打补丁。配置、私有网络、卷权限和验收步骤见 [官方记忆部署](official-memory/README.md)。运行服务/contract 类型检查、服务测试和隔离 PostgreSQL 测试，再以真实模型完成回答、读取 Core 采集记录、跨房间验证召回。HTTP 健康和协议替身不代替真实记忆验收。

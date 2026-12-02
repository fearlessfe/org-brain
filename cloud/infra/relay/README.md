# 按服务器 IP 独立部署 Orca Relay

此配置在一台服务器上运行一个 `combined` Relay，同时负责分配连接和转发 WebSocket。Nginx 对外提供 HTTPS 和 WSS，SQLite 数据保存在 Compose 命名卷中。服务器需要 Docker、Compose v2 和一个客户端可以访问的 TCP 端口。

## 准备地址和密钥

在服务器的 `/etc/orca-relay` 目录准备以下三个文件。这个目录也可以通过 `RELAY_CONFIG_DIR` 指定。

| 文件 | 用途 |
| --- | --- |
| `fullchain.pem` | TLS 证书链。证书的 Subject Alternative Name 要包含实际服务器 IP，客户端要信任签发机构。 |
| `privkey.pem` | 与 TLS 证书匹配的私钥，仅供 Nginx 读取。 |
| `jwks.json` | 用于验证主机令牌的公钥集，包含签发方的 ES256 公钥。Nginx 工作进程需要有读取权限。 |

首次在自己的服务器验证 HTTPS 时，也可以在新的证书目录里生成短期自签证书。把示例 IP 换成实际 IP，IPv6 在 `subjectAltName` 中使用原始地址，不加方括号。将生成的两个文件放在上述配置目录，在测试机上用 `curl --cacert fullchain.pem` 验证。

```sh
umask 077
openssl req -x509 -newkey rsa:2048 -nodes -days 7 -subj '/CN=Orca Relay' \
  -addext 'subjectAltName=IP:203.0.113.10' -keyout privkey.pem -out fullchain.pem
```

如果已有令牌签发服务，将其公钥集保存为 `jwks.json`，并在下方的 `.env` 中设置 `ORCA_RELAY_AUTH_ISSUER` 为令牌中的 `iss`。轮换签名公钥时同步更新该文件并重新创建 gateway 容器。

如果只需先独立运行服务端，可以在管理机的新目录生成一对签名密钥。以下命令需要 OpenSSL 和 Node.js，仅将生成的 `jwks.json` 复制到服务器，设为可读（例如 `0644`）。`issuer.pem` 由签发方保管。

```sh
umask 077
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out issuer.pem
node -e 'const fs = require("node:fs"); const key = require("node:crypto").createPublicKey(fs.readFileSync("issuer.pem")); console.log(JSON.stringify({keys: [{...key.export({format: "jwk"}), kid: "relay-1", alg: "ES256", use: "sig"}]}))' > jwks.json
```

## 启动

在仓库的 `cloud/infra/relay` 目录创建 `.env`。把示例 IP 换成实际 IP，签名密钥用 `openssl rand -hex 32` 生成并持久保存。该密钥用于 Relay 签名连接分配结果。

```dotenv
RELAY_ORIGIN=https://203.0.113.10:8443
RELAY_HTTPS_PORT=8443
ORCA_RELAY_ASSIGNMENT_SIGNING_KEY=<填入生成的随机值>
```

标准 HTTPS 端口用 `RELAY_ORIGIN=https://203.0.113.10` 和 `RELAY_HTTPS_PORT=443`。IPv6 地址用方括号，例如 `https://[2001:db8::10]:8443`。地址末尾不要加斜杠。放通对外端口后运行：

```sh
docker compose config -q
docker compose up -d --build
docker compose logs --tail=30 relay gateway
```

## 验证

从客户端网络访问实际 IP。使用私有 CA 时给 curl 加上 `--cacert /path/to/ca.pem`。

```sh
curl --fail https://203.0.113.10:8443/health
curl --fail https://203.0.113.10:8443/ready
```

`/health` 检查进程，`/ready` 检查数据库和公钥集地址是否可访问。首次启动两者都应返回 HTTP 200。`docker compose down` 会保留数据卷，下次启动可继续使用。备份时同时保存数据卷、`.env` 和证书配置。

这套服务可以独立启动。桌面主机要实际注册，需要签发方提供 `aud=orca-relay`、`purpose=host-control` 且绑定主机身份的有效令牌。当前 Workspaces 桌面端需要另行接入该签发流程才能通过自建 Relay 配对。

## 使用 Workspaces 账号配对 Android

单机 Relay 可以直接向现有 Supabase Auth 的用户接口验证桌面会话。为 `relay` 容器增加以下环境变量，并将前面生成的 `issuer.pem` 只读挂载到指定路径。私钥须允许容器运行用户读取。账号接口使用部署者配置的可信地址，在公网传输时使用 HTTPS。

```yaml
services:
  relay:
    environment:
      ORCA_RELAY_WORKSPACE_USER_URL: http://auth:9999/user
      ORCA_RELAY_WORKSPACE_KEY_FILE: /run/secrets/issuer.pem
      ORCA_RELAY_JWKS_URL: http://127.0.0.1:8080/.well-known/workspace-relay-jwks.json
    volumes:
      - ${RELAY_CONFIG_DIR:-/etc/orca-relay}/issuer.pem:/run/secrets/issuer.pem:ro
```

示例中的 `auth` 需要在该容器网络上解析到现有的 Workspaces Auth。桌面开发配置 `client.json` 设置 `PROJECT_ASSISTANT_RELAY_URL` 为手机也能访问的 HTTPS 源地址。Relay 会签发有效期十分钟、绑定账号和主机公钥的令牌。桌面端使用同一 Workspaces 会话续期，建立主机连接时还要证明持有对应私钥。

在电脑上登录 Workspaces，打开手机配对，选择支持跨网络的连接模式。用 Android 客户端扫描二维码。验收时让手机使用移动数据，在手机上读取电脑状态，断开后重新连接。手机通过二维码和设备凭据连接电脑；原生 Workspaces 页面的账号登录和业务 API 地址由移动构建单独配置。

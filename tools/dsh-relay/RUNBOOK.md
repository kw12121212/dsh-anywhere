# dsh-relay 运维手册

> 状态：初版代码，**未部署**。老板确认「开始」之前，不要执行第 2 节以后的任何步骤。

## 1. 它做什么

| 公网端口 | 服务 | 家里目标（写死，不能改） |
|---|---|---|
| 27443 | 控制口，只给家里 agent 用 | — |
| 13080 | dsh | 127.0.0.1:13081（认证网关） |
| 18791 | discovery | 127.0.0.1:18792（发现、更新、诊断） |
| 27422 | ssh | 先验设备证书，再到 127.0.0.1:2222 |

- 公网主机只搬密文，不可信，也不做任何授权。
- dsh 与 discovery 的目标收到的每条连接都以 PROXY protocol v2 头开始。目标**必须**能解析它，否则 TLS 握手会失败。来源地址只能用于限流和审计。

## 2. 生成证书（在家里主机）

```sh
dsh-relay pki --dir ~/.config/dsh-relay --server-ip <公网IP>
```

- `relay-ca-key.pem` **只留在家里**。
- 拷到公网主机的只有三个文件：`server.pem`、`server-key.pem`、`relay-ca.pem`。
- 叶证书有效期 2 年。续期：同一命令加 `--renew`，再把 server 的两个文件拷过去。两端都会在下次握手时重读证书，不用重启。
- 更换 CA 不同：server 只在启动时读 `--ca`，要重启；agent 在下次重连时生效。先让两端的 `relay-ca.pem` 同时包含新旧两张 CA 证书，再换叶证书，最后去掉旧 CA。

## 3. 部署顺序

前提：认证网关（13081）和发现服务（18792）已经在家里运行并通过验收。

1. 构建：`CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o dsh-relay .`（先过 `go test ./...`）。
2. 公网主机：建系统用户 `dsh-relay`；二进制放 `/usr/local/bin/`；三个证书文件放 `/etc/dsh-relay/`，属主 `root:dsh-relay`，权限 0640；安装 `deploy/dsh-relay-server.service` 并启动。
3. 此时从外部连接三个数据口，应立即断开且收到 0 字节。
4. 家里主机：二进制放 `~/.local/bin/`；安装 `deploy/dsh-relay-agent.service`，填好公网 IP 并启动。它是用户级服务，先确认 `loginctl show-user $USER -p Linger` 为 `yes`，否则用 `loginctl enable-linger` 打开，不然没人登录时不会运行。公网一侧日志出现 `agent_online`。

frps 与它端口不冲突，可以并存。

## 4. 打开 SSH

不加 ssh 参数时，27422 一律拒绝。打开前先完成：

- 家里 sshd：`PermitRootLogin no`、`AllowUsers <用户名>`、`LoginGraceTime 20`，清理不用的公钥。
- agent 启动参数加上这四项，缺一不可：

  ```sh
  --ssh-cert  <家里 LAN CA 签发的服务端证书>
  --ssh-key   <它的私钥>
  --device-ca <设备 CA 公开证书，用来校验来访设备>
  --ssh-allow <允许文件，由认证网关在登记和吊销设备时更新>
  ```

在外面的电脑上，`connect` 的 `--ca` 指的是**家里 LAN CA**（用来确认对面真是家里），不是设备 CA；`--server-name` 填家里服务端证书上的主机名。

允许文件每行一个设备证书的 SHA-256。取指纹：

```sh
openssl x509 -in device.pem -outform der | sha256sum
```

- 文件缺失，或其中任何一行格式不对，都会拒绝所有人。
- 改动即时生效：新连接马上按新名单判断，已有会话在 5 秒内被断开。请用「写临时文件再改名」的方式更新。

在外面的电脑上按 `dsh-relay connect -h` 里的示例配置 `ssh_config`。

## 5. 限额

格式：`总并发/单IP并发/每秒新建/突发`。

| 服务 | 默认 |
|---|---|
| dsh | 192/48/20/60 |
| discovery | 48/12/5/20 |
| ssh | 8/3/0.5/5 |

默认值是估计的，部署实测时按日志里的 `rejected` 校准，例如 `--limit dsh=256/64/30/90`。

`rejected` 的 `reason`：

| 值 | 含义 |
|---|---|
| `no_agent` | 家里不在线 |
| `ip_rate`、`ip_concurrency` | 单个来源超限 |
| `service_full` | 该服务总并发用满 |
| `too_many_sources` | 来源数量过多，暂不接受新来源 |
| `tls`、`hello` | 控制口上的无效 agent 或扫描 |
| `target_unavailable` | 家里的目标服务没有运行 |
| `device_certificate` | 来访设备没有有效证书 |

三个服务的总并发之和不能超过 512（agent 的上限），超过时 server 拒绝启动。

同一原因每秒最多记一行，`suppressed` 是其间省略的条数。

## 6. 回退

停掉 agent 即可：`systemctl --user stop dsh-relay-agent`。三个公网口立即变为连上就断，LAN 与 Tailscale 不受影响。

**不要**为了回退把 dsh 指到 dsh-web 的 13080。那样公网上只剩一把 token 钥匙，程序也没有提供这种参数。

## 7. 已知限制

- 只监听 IPv4，只支持一个 agent 在线。
- 三个服务共用一条 TCP 连接，丢包时大文件下载可能拖慢聊天。
- 一侧先结束发送后，另一侧最多还能再传 60 秒。HTTP、WebSocket、SSH 都不受影响。
- 家里突然断网时，公网一侧最长约 30 秒才发现；这期间的新连接会挂起，由客户端自己的超时负责换路线。

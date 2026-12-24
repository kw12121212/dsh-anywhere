# dsh-authgw 运维手册

> 状态：初版代码，**未部署**。老板确认「开始」之前，不要执行第 2 节以后的任何步骤。

**上线、回退和检查统一按 [`docs/public-access-runbook.md`](../../docs/public-access-runbook.md) 做。** 单元、防火墙与 Tailscale 命令由 `dsh-access render` 生成；本手册只讲这个组件自己。

## 1. 它做什么

放在本机 dsh-web 前面。每个请求都要过三关：设备证书 → 设备没有被吊销或过期 → 有效会话（六位动态码换来的）。

| 入口 | 谁用 | 来源地址怎么来 |
|---|---|---|
| `<局域网IP>:13080` | 家里 Wi-Fi 直连 | 连接本身 |
| `127.0.0.1:13081` | dsh-relay agent、`tailscale serve --tcp` | 必须带的 PROXY protocol v2 头 |
| `<局域网IP>:13082` | 新设备登记，只在 `onboard` 运行期间打开 | 连接本身 |
| `127.0.0.1:13083` | 远程一次性登记，只在 `onboard --remote` 运行期间打开 | 必须带的 PROXY protocol v2 头 |

上游固定为 `127.0.0.1:13080`。

## 2. 首次准备

```sh
dsh-authgw init
```

- 状态在 `~/.config/dsh-authgw`，只有本人可读。
- `device-ca-key.pem` 要离线备份。丢了它，所有设备到期后都要重新登记。
- 不要手改 `state.json`。它损坏时，网关拒绝启动，不会当作空状态继续。
- 状态目录、`state.json` 或 `device-ca-key.pem` 对别人开放时也拒绝启动：目录改回 700，文件改回 600。

## 3. 包装命令

`70-dsh-web-wrap` 用 `deploy/dsh-web-wrap.conf` 给 dsh-web 套上包装，并把 `dsh-url` 改成读包装写出的文件。它会重启 dsh-web，必须先经老板批准。

包装之前，`20-gateway` 会用现有的 `dsh-url` 备好启动地址文件。网关给每台设备换到登录后会保存，之后 dsh-web 重启也不需要重换。

## 4. 部署网关

执行 `20-gateway`。`dsh-lan.socket` 占着 `<局域网IP>:13080` 时，网关每 5 秒重试一次，本机入口不受影响；`80-front-door` 停掉它之后，网关几秒内自动接管。

网关证书每次握手重读，续期后不用重启。证书主机名必须是 `--host` 里的主机名；有效期不超过 800 天。

## 5. 登记设备

```sh
dsh-authgw onboard --label "老板的手机"            # 手机扫码
dsh-authgw onboard --label "办公电脑" --ssh --text  # 电脑粘贴文字，并允许 SSH
```

**核对两边显示的指纹一致**再按 `y`。没有跳过的选项，也不能在脚本里运行。

### 远程一次性登记

只用于设备主人不在家、且老板已批准的那一次。谁来确认、登记码与配对码怎么交接、收尾核对，照 [`docs/public-access-runbook.md`](../../docs/public-access-runbook.md) 第 5 节「远程一次性登记」做。

```sh
dsh-authgw onboard --remote --label "<设备名>" --text
```

- 不需要预先知道手机的节点名或地址，由手机屏幕上的 6 位配对码确认是本人的手机。
- 登记码末尾多一段 `;enrollhost=<家里主机名>:13083`，手机据此经内嵌 Tailscale 登记。电脑不支持，会直接拒绝。
- 命令会依次执行：确认 13083 没有映射 → 网关打开 `127.0.0.1:13083` → 新增映射并核对其他映射没变 → 显示登记码 → 录入配对码 → 显示设备名、来源与指纹并由人确认 → 撤销映射并核对回到原样。需要能免密运行 `sudo -n tailscale`。
- 手机先请求 `/enroll/preflight`：注册码和私钥证明都对，才在手机上生成并显示配对码。预检不占用注册码，也不打扰终端。
- 配对码是 6 位数字，只接受老板本人私聊发来的、手机上正在显示的那一个。键入时不显示；格式不对不计次；**错满 3 次即作废**，关闭登记口并撤销映射。
- 明文配对码不发给网关，只在终端与手机两边各算一个绑定注册码的承诺来比较。码与承诺都不写日志、不落盘。
- 没有 PROXY 头的连接直接断开。来源地址只供核对与审计，不用来放行或拒绝；本机其他程序也能伪造它，所以配对码和指纹都必须核对。

| 命令的提示 | 处理 |
|---|---|
| 13083 已有映射，未做任何改动 | 确认是上次残留后手工撤销，再重新运行 |
| 运行中的网关不支持远程登记 | 先按第 4 节更新网关 |
| 配对码连续 3 次不正确，本次登记已作废 | 确认码来自老板本人，再重新运行，换新登记码 |
| 没有输入配对码，已取消 | 输入被关闭；重新运行 |
| 新增 tailnet 映射失败，或状态与预期不符 | 命令已尝试撤销；核对后再试 |
| 映射没有撤销，或其他映射与执行前不同 | 立即按下面处理，并人工核对 |

手工撤销与核对。录入配对码时终端不回显，命令被 `kill -9` 等强行结束后可能保持不回显，所以先用 `stty echo` 恢复（看不见输入也照常键入并回车）：

```sh
stty echo
sudo -n tailscale serve --tcp=13083 off
tailscale serve status --json      # 不应再有 13083，其他映射与执行前一致
```

退出码不是 0 时设备也可能已经登记成功，用 `dsh-authgw device list` 核对；不该有的设备立即 `device revoke`。

每次登记（本机与远程）都在网关日志里留下 `enroll_` 开头的记录：打开、预检、请求、配对码提示与结果（含第几次）、确认、签发、拒绝、超时、关闭。里面有窗口编号、来源地址和指纹，没有注册码、配对码及其承诺、密钥。

### 电脑命令行

电脑命令行用途（SSH）在那台电脑上申请证书，私钥不离开它：

```sh
dsh-authgw enroll --code - --ca <LAN CA.pem> --out ~/.config/dsh-relay   # 运行后粘贴整行文字，再回车
```

- `--code -` 从标准输入读，注册码不会留在命令历史里。
- `--ca` 是签发家里**服务端**证书的 LAN CA。
- 写出 `device.pem`（设备证书在前，设备 CA 在后）和 `device-key.pem`，直接交给 `dsh-relay connect` 的 `--cert`、`--key`。
- 中转 agent 校验 SSH 设备时，`--device-ca` 用状态目录里的 `device-ca.pem`，`--ssh-allow` 用 `export/ssh-allow`。

## 6. 日常管理

```sh
dsh-authgw device list
dsh-authgw device revoke <设备ID>      # 1 秒内断开，SSH 会话 5 秒内断开
dsh-authgw sessions revoke --all       # 所有设备下次要重新验证
dsh-authgw device totp-qr <设备ID>     # 备份用；等于多一份密钥，平时别用
```

网关没在运行时，`list`、`revoke` 直接改状态文件，下次启动生效。

设备变动时自动更新两个文件：

| 文件 | 给谁 |
|---|---|
| `export/ssh-allow` | dsh-relay agent 的 `--ssh-allow` |
| `export/devices.json` | 发现服务 |

- 两个名单都保留已过期的证书。`devices.json` 里 `active` 只表示没有吊销，是否过期要看 `not_after`；SSH 由中转 agent 在 TLS 校验时拒绝过期证书。
- 每个文件原子替换，但两个文件之间可能有短暂不一致。
- 登记或换发报错时，状态文件和两个名单会恢复原样；如果磁盘一直写不进去，恢复也可能失败。排除磁盘问题后，用 `device list` 核对再重试。
- 吊销命令报「没有完整保存」时：设备已当场断开，但名单可能还没更新。状态文件也可能没存下。排除磁盘或权限问题后，**再执行一次直到成功；在那之前不要重启网关**，否则这台设备可能恢复可用。
- 输错动态码的锁定只在内存里，重启网关会清零。已用过的动态码重启后仍不能再用。

## 7. 客户端看到的错误码

| 状态 | `code` | 含义与处理 |
|---|---|---|
| 403 | `device_revoked`、`device_expired`、`device_unknown` | 回家重新登记；**不要换路线重试** |
| 401 | `login_required` | 提交动态码 |
| 401 | `invalid_code` | 码错、过期或已用过；等下一个 30 秒 |
| 429 | `too_many_attempts` | 按 `Retry-After` 等待 |
| 503 | `state_unavailable` | 家里网关写不了状态文件；检查磁盘与权限，之后重试 |
| 502 | `upstream_unavailable` | dsh 没有响应，或启动地址文件过时 |

证书不是本家签发时，TLS 直接失败，没有状态码。

## 8. 回退

执行 `80-front-door` 的回退，再按需回退 `20-gateway`。设备与状态保留，再次启用不用重新登记。**不要**把公网入口直接指到 dsh-web。

## 9. dsh 升级检查

升级 dsh 后，先在隔离实例上确认这些没变，再升级正式环境：

- 启动行仍是 `dsh web: <地址>?token=…`；
- `GET /?token=…` 仍返回 303 和 `dsh-auth-*` cookie；
- `HEAD /api/__gw-login-check` 未登录时仍返回 401，已登录时仍返回 404；网关靠它判断登录是否失效，其他结果一律当作 dsh 不可用（502）；
- 启动 token 仍只在 `/` 与 `/connect` 有效。

# 公网接入：上线与运维手册

> **老板确认「开始」之前，不要执行第 2 节以后会改动现网的任何一步。** 生成文件、不带参数运行步骤脚本、只读检查都不改现网。

设备按「局域网 → 公网中转 → Tailscale」的顺序找路，三条路都先到家里的认证网关。各组件自己的参数、错误码和限额见 `tools/dsh-relay`、`tools/dsh-authgw`、`tools/diagserve` 里的 RUNBOOK。

## 1. 老板要亲自做或批准的事

| 事项 | 什么时候 | 说明 |
|---|---|---|
| 确认「开始」 | 最先 | 之前只做准备 |
| 收窄 Tailscale 策略 | 第一件事 | 公网主机现在能读到家里的管理接口。照生成的 `tailscale-policy.md` 改 |
| 在 Windows 上运行 `firewall.ps1` | 部署网关之前 | 需要管理员身份；两道防火墙都会加规则 |
| 云安全组 | 见第 4 节 | 27443、13080、18791 已放行；27422 等 `90-ssh` 检查通过后才放行；7000 在 `95-frp-down` 之后撤掉。不要开 18792、18793、13082、7400、80、443；2222 是公网主机自己的 SSH，不要动 |
| 批准重启 dsh-web | `70-dsh-web-wrap` | 会中断所有 Bot。执行和回退都要单独批准 |
| 加固家里 sshd | `90-ssh` 之前 | `PermitRootLogin no`、`AllowUsers <用户名>`、`LoginGraceTime 20`，清理不用的公钥 |
| 升级所有手机和电脑 | `80-front-door` 之前 | 没升级的设备在切换后进不来 |

**发布新 App 与桌面端还有一个前置：** 安装包必须内置家里的两张根证书。发版前要备齐三样：本机的 `home-roots.pem`、仓库里的指纹清单、GitHub 的 secret，做法见 2.1。缺任何一样，发版或打包都会停下。

家里主机 05:00 到 08:00 关机。步骤脚本从 04:00 起拒绝执行，回退随时可以。

## 2. 准备

### 2.1 证书

共有三套 CA 和一张备用根。**私钥都不上公网主机，不进仓库、日志和聊天。**

| CA | 用途 | 怎么来 | 要离线备份的私钥 |
|---|---|---|---|
| LAN CA | 证明「这是我家」 | 已有，在 `~/.dsh/tls` | `root-ca-key.pem` |
| 设备 CA | 证明「这是登记过的设备」 | `20-gateway` 执行时由 `dsh-authgw init` 生成，在 `~/.config/dsh-authgw` | `device-ca-key.pem` |
| 中转 CA | 公网主机与家里互相确认 | `40-relay-server` 执行时由 `dsh-relay pki` 生成，在 `~/.config/dsh-relay` | `relay-ca-key.pem` |
| 备用根 | 将来更换 LAN CA 时，旧 App 仍能连上 | 下面的命令 | `backup-root-key.pem`，存好后从本机删除 |

```sh
T=~/.dsh/tls
dsh-access certs issue --dir ~/.config/dsh-access/certs --ca $T/root-ca.pem --ca-key $T/root-ca-key.pem --host <规范主机名>
dsh-access roots backup --dir <离线介质上的目录>
dsh-access roots bundle --root $T/root-ca.pem --backup <离线介质上的目录>/backup-root.pem --out ~/.config/dsh-anywhere/home-roots.pem
```

`home-roots.pem` 只有公开证书，打包 App 和桌面端时自动读取。

**发版前还要登记这两张根证书，** 顺序如下：

1. **填指纹清单。** 对 `root-ca.pem` 和 `backup-root.pem` 分别运行下面的命令，结果填进 `scripts/home-root-fingerprints.json` 的 `current`（在用的根）和 `backup`（备用根），提交到 `dev`。清单只放指纹，不放证书。`backup` 还是 `null` 时不能发版，**不要填假值**。

   ```sh
   openssl x509 -in <证书> -noout -fingerprint -sha256 | cut -d= -f2 | tr -d : | tr A-F a-f
   ```

2. **设置 GitHub secret。** 桌面三平台在 GitHub 上打包，从这里取证书：

   ```sh
   base64 -w0 ~/.config/dsh-anywhere/home-roots.pem | gh secret set DSH_HOME_ROOTS_B64 --repo <仓库>
   ```

   只能放这个公开证书文件，**任何 `*-key.pem` 都不能放**。

发版时会核对三次，每次都要求恰好两张、不重复、都是 CA、在有效期内，并且指纹与清单逐张一致：

| 核对什么 | 在哪里 | 不符时 |
|---|---|---|
| 本机的 `home-roots.pem` | `npm run release` 的预检（`--dry-run` 也查）和 Android 发布脚本 | 停在升版之前 |
| GitHub secret | 打包之前，`scripts/ci-home-roots.mts` | 不打包 |
| **最终安装包**里取出的证书 | 桌面：打包后、上传前；Android：同步和上传之前 | 桌面不发布；Android 不同步、不上传 |

Android 在桌面发布之后才构建。如果只有 APK 核对失败，桌面新版已经发出，手机仍停在旧版；修好后重跑同一条发版命令即可。

手工核对任意安装包（需要 `7z`；deb 另需 `dpkg-deb`）：

```sh
node scripts/verify-package-roots.mts <安装包>...
```

**更换或增加根证书时，** 本机文件、指纹清单、GitHub secret 要一起更新，再发新版。已经装好的旧版只认旧的两张，所以先让设备升级，再更换家里在用的证书。

离线备份的做法：把私钥拷到加密的 U 盘，至少两份，分开放；再用 `openssl pkey -in <文件> -noout` 确认能读。

### 2.2 构建程序

App 和桌面端不在这里构建，走固定发版入口 `npm run release -- <版本>`，先完成 2.1 的登记。

四个工具的 `go.mod` 都要求 Go 1.27.5（更早的 1.27 标准库有已知漏洞）。本机 Go 较旧时会自动下载并切换到 1.27.5；离线又没有缓存，或设了 `GOTOOLCHAIN=local`，会直接报错，不会用旧版本构建。

四个工具各自先过测试再构建，放进同一个目录：

```sh
for t in dsh-access dsh-authgw dsh-relay diagserve; do
  (cd tools/$t && go test ./... && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o <程序目录>/$t .) || break
done
go version <程序目录>/*   # 每个都应是 go1.27.5 或更新
```

### 2.3 配置与生成

写一份 `~/.config/dsh-access/site.json`（各项含义见 `dsh-access render -h`）：

```json
{
  "host": "home.example.ts.net",
  "lan_ip": "192.168.1.10",
  "lan_cidr": "192.168.1.0/24",
  "relay_ip": "203.0.113.10",
  "relay_ssh": "relay",
  "home_tailnet_ip": "100.64.0.7",
  "bin_src": "/home/me/dsh-access-bin",
  "tailnet_ports": [8642, 9119]
}
```

```sh
dsh-access render --config ~/.config/dsh-access/site.json --out ~/dsh-access-rollout
```

配置有一处不对就不会生成任何文件。生成的脚本要逐个看过再用。

## 3. 每一步怎么做

```sh
cd ~/dsh-access-rollout/steps
./20-gateway.sh            # 只打印，不改动
./20-gateway.sh run        # 执行：检查前提 → 保存原状 → 改动 → 核对
./20-gateway.sh rollback   # 回到第一次执行之前
```

- 前提不满足时会直接退出，不改动任何东西。
- 中途失败会停下，说明停在哪里，**不会自动回退**。查清原因后可以重跑，或回退。
- 回退前先核对这份保存。缺了、变了，或是没有清单的旧格式，就拒绝回退，什么都不改；处理办法见第 6 节。
- 重复执行不会覆盖最初的保存。保存在 `~/.local/state/dsh-access`。
- 保存的内容包括文件、单元是否启用和是否运行、Tailscale 映射；回退照这份恢复，原来停着的服务不会被启动。
- 后面的步骤还依赖它时，会提示先回退哪一步。

每一步之后都做检查，留下证据，再做下一步：

```sh
dsh-access check --config ~/.config/dsh-access/site.json --at home --lan-ca ~/.dsh/tls/root-ca.pem --out ~/dsh-access-evidence
```

`--at` 换成 `lan`（局域网里另一台设备）、`public`（不在家也不开 Tailscale）、`relay-host`（公网主机）。把 `dsh-access`、`site.json` 和公开的 `root-ca.pem` 拷过去就能运行。**「未验证」不算通过**，要换到对应位置再查。全部步骤做完之前，`home` 里有些项目会失败，对照下表看即可。

## 4. 上线顺序

| 顺序 | 做什么 | 通过标准 |
|---|---|---|
| 1 | 收窄 Tailscale 策略 | `--at relay-host` 全部通过 |
| 2 | Windows：`.\firewall.ps1 add -Run` | 部署后 `--at lan` 通过 |
| 3 | `10-cert-timer` | 定时器运行，三张证书正常 |
| 4 | `20-gateway` | 13081 已打开，设备名单已导出 |
| 5 | `30-discovery` | tailnet 看不到管理接口，本机仍可用 |
| 6 | `40-relay-server` | 从公网连三个数据口，连上就断、没有数据 |
| 7 | `50-relay-agent` | `--at public` 全部通过 |
| 8 | `60-tailnet-test` | 已登记的设备经 13084 能用，来源地址真实 |
| 9 | `70-dsh-web-wrap`（老板批准） | 日志里没有 token，dsh 正常 |
| 10 | 升级所有设备（第 5 节；先不绑定） | 未绑定仍走旧入口；绑定放到第 11 步同窗 |
| 11 | 绑定并执行 `80-front-door`（同一维护窗口） | 切前门后三条路线都能用、能看更新；没有设备证书进不来 |
| 12 | 注销旧登录（第 5 节） | 旧 App 与旧浏览器会话失效 |
| 13 | `90-ssh`，再放行 27422 | 有证书能登录，没有证书连不到 sshd |
| 14 | `95-frp-down`，再撤掉 7000 | 7000 连不上，三个服务正常 |

**先升级、后绑定：** 新 App 绑定后只走家里的认证网关；切前门之前 13080 仍是旧入口，已绑定设备会停在“正在连接”或离线，不会进入团队页。不要在切前门前单独绑定后等待；绑定和 `80-front-door` 必须放在同一个维护窗口。切前门前没有升级或没有绑定的设备，切换后旧入口进不来。

`70-dsh-web-wrap` 不能在 Bot 的会话里直接运行：重启会把脚本自己也结束。脚本会识别这种情况，并给出改用的命令。批准后执行：

```sh
./70-dsh-web-wrap.sh run --owner-approved-dsh-web-restart
```

`95-frp-down` 之前，先盘点谁还在用 frp 的 `gamepcssh` 和 `gamepcdsh`，记下名单并确认都已改走新入口。停用后保留配置和程序，稳定观察后再清理。

## 5. 设备：升级、登记、注销旧登录

1. **升级。** 手机装新版 App，电脑装新版桌面端。**此时先不要绑定**；旧入口仍可用，不影响使用。
2. **把绑定与切前门放在同一个维护窗口。** 先升级所有设备；准备好切换前门后，再在窗口内按本节（或远程登记一节）在各自家里的终端运行 `dsh-authgw onboard --label "<设备名>"`，手机扫码；电脑加 `--text` 后粘贴文字，核对两边指纹一致再按 `y`。绑定后设备会离线等待，随即执行第 4 节第 11 步 `80-front-door`。不要在切前门前单独绑定后等待。
3. **切换后逐台确认。** 绑定后显示“正在连接”或离线是切前门之前的预期状态，不是登记失败；切前门完成后立即逐台确认能登录、能看更新。切前门前没有升级或没有绑定的设备，切换后旧入口进不来。
4. **注销旧 dsh 登录。** 切换并确认三条路线都正常后，在 dsh 的设备管理里注销所有旧登录。旧 cookie 最长一年有效，不注销的话，回退前门时它们会重新可用。

丢了设备：`dsh-authgw device revoke <设备ID>`，立即断开。

### 远程一次性登记

设备主人不在家时的临时例外，只支持手机，不能同时允许 SSH（`--ssh` 会被拒绝），每次都要老板批准。默认仍在家里登记。命令的细节与错误处理见 [`tools/dsh-authgw/RUNBOOK.md`](../tools/dsh-authgw/RUNBOOK.md) 第 5 节。

它只在命令运行期间（最长 10 分钟）临时新增一条 tailnet 映射：`13083 → 127.0.0.1:13083`。**不要为它改动 13080、18791、ACL、SSH、frp、防火墙或 dsh-web。**

这 10 分钟从开窗算起，到终端输入 `y` 为止，多出来的时间是留给手机提交之前的交接。手机提交后的等待没有变长：现有手机 App（1.26.0 及之前）提交后最多等 330 秒（5 分 30 秒），所以**手机提交后仍要在 5 分钟内完成配对码录入与指纹确认**，并且不能超出这 10 分钟。放宽手机端的等待与提示要等后续版本。

**开始之前**

- 手机上是带新登录方式的 App，内嵌 Tailscale 以前连上过。从没连过的手机不能远程登记。
- 家里运行的网关已是支持远程登记的版本。
- 不需要知道手机在 Tailscale 里叫什么：手机屏幕上的配对码就是身份。
- 运维记下原状：`tailscale serve status --json | sha256sum`，并确认 13083 没有映射。

**步骤**

1. 运维在家里电脑的终端运行：

   ```sh
   dsh-authgw onboard --remote --label "<设备名>" --text
   ```

2. 把显示的那一行登记码经安全通道只交给老板。它含一次性注册码，**不进群聊、日志、截图和工单**。
3. 老板在手机的绑定页粘贴。手机先向家里预检注册码和自己的私钥证明，**通过后才显示 6 位配对码**，同时显示登记目标（家里主机名、设备名）和公钥指纹。目标不对，或不是自己发起的，就不要报码。
4. 老板本人把手机上**正在显示**的配对码，经**私聊**发给运维。不发群、不写日志、不截图留存。
5. 运维在终端录入这 6 位数字。键入时不显示；格式不对会重新提示，不计次数。**错满 3 次，本次登记作废并关闭**。运维只接受老板本人私聊发来的码。
6. 配对码通过后，终端才显示设备名、来源地址和公钥指纹。运维把它们发到同一个私聊。
7. 老板核对指纹与手机上显示的**完全一致**，并明确回复确认。运维这时才输入 `y`；指纹显示之前键入或随配对码一起粘贴的内容会被丢弃，不算确认。不一致、没有回复或有任何疑问，都输入 `n`。
8. 老板在手机上确认一次，完成登记。如果前门还没切到新网关，手机会显示“正在连接”或离线，不会进入团队页；这是预期状态，不是登记失败。绑定后设备不再使用旧 token 入口，必须在切前门同一维护窗口内完成。

**剩下的风险**

- 来源地址只记入审计，不用来放行或拒绝。tailnet 上能连到 13083 的任何设备都能发请求；没有注册码和私钥证明的，不会打扰终端。
- 注册码泄露时，别人可能抢先用掉它，终端也会提示录入配对码；但他给不出老板手机上的码。这时老板的手机会提示注册码已用过，运维输错或取消后重新开始即可。
- 这是老板账号上的确认，不等于本人在场：私聊账号或手机被别人拿到时，确认可能被冒用。

**结果**

| 情况 | 会怎样 | 怎么办 |
|---|---|---|
| 成功 | 终端显示已登记，映射自动撤销 | 做下面的收尾核对 |
| 配对码错满 3 次 | 登记口关闭，映射自动撤销，手机提示配对码已作废 | 查清码从哪里来，再重新运行，换新登记码 |
| 输入 `n` | 不签发任何东西，注册码作废 | 查清原因后重新运行 |
| 满 10 分钟 | 登记口关闭，注册码作废 | 核对设备名单后重新运行，换新码 |
| 命令被中断 | 登记口关闭，映射自动撤销 | 核对设备名单后重新运行 |
| 按 `y` 后刚好到时或被中断 | 已经开始签发的会做完，命令显示实际结果 | 以命令显示和设备名单为准 |
| 终端显示登记完成，手机却没有成功 | 设备已经生效，但手机没收到 | 吊销这台设备，再重新运行 |
| 提示 13083 已有映射 | 什么都没有改 | 确认是上次残留后，按下面手工撤销 |

**收尾核对**（无论成败都做，并记下命令的退出码）

```sh
dsh-authgw device list                             # 只应有预期的设备，不该有的立即 device revoke <设备ID>
tailscale serve status --json | sha256sum          # 与开始前一致
ss -ltn | grep -E ':(13082|13083)' || echo 未监听
journalctl --user -u dsh-authgw --since -15min | grep enroll_   # 打开、预检、请求、配对码、确认、结果、关闭
```

**手工撤销残留映射。** 命令被强行结束（例如 `kill -9`、断电）时映射可能留下。它只指向已关闭的端口，但仍要撤掉。

录入配对码时终端不回显；如果命令正好在这时被强行结束，终端可能一直不显示键入的内容。先运行 `stty echo` 恢复（看不见输入也照常键入并回车），再撤销映射：

```sh
stty echo
sudo -n tailscale serve --tcp=13083 off
tailscale serve status --json | sha256sum          # 应回到开始前的值
```

登记错了，或老板事后否认：立即 `dsh-authgw device revoke <设备ID>`。

## 6. 回退

倒着顺序执行对应步骤的 `rollback`。最常用的是前门：

```sh
./80-front-door.sh rollback
```

它先停掉公网中转并确认，再恢复局域网和 Tailscale 的旧入口。**没有网关保护的 dsh-web 在任何时候都不能从公网到达**，不要为了回退改中转的目标，程序也没有这个参数。回退后公网中转保持停止。

- 包装的回退会再次重启 dsh-web，同样要老板批准；要先退 `80-front-door`。包装还在时不能退 `20-gateway`，否则 dsh-web 下次起不来。
- 升级过 `20-gateway` 时，要先用 `./20-gateway.sh upgrade-rollback` 逐次撤销升级，才能回退整步。
- 提示「保存不完整」时没有任何改动。不要删除或手改 `~/.local/state/dsh-access` 和公网主机上的 `/root/dsh-access-before`，也不要补写清单：旧格式分不清「原来就没有」和「备份丢了」。先把整个目录另存一份，由人逐项确认原来的文件，再手工恢复。
- `30-discovery` 回退时会先确认公网主机仍连不到家里；确认不了，就不恢复 tailnet 上的管理接口。
- 设备和设备 CA 都保留，再次上线不用重新登记。
- Tailscale 策略的回退是把另存的旧策略贴回去；防火墙是 `.\firewall.ps1 remove -Run`。

### 回退演练

正式切换前必须做一次，并留下证据：

1. `80-front-door` 执行后，用 `--at public` 确认通过。
2. 执行 `80-front-door` 的回退。
3. 从公网确认 13080 拿不到任何数据：`--at public` 的 `public-13080` 此时应为「失败，对方没有出示家里的证书」。这正是想要的结果，表示公网通路已断。
4. 确认旧 App 经局域网和 Tailscale 仍能使用。
5. 再次执行 `80-front-door`，并启动中转：`systemctl --user enable --now dsh-relay-agent`。

## 7. 对应 POC

| POC | 用什么做 | 通过标准 |
|---|---|---|
| P0 准备与整改 | 第 1、2 节；`10-cert-timer`、`20-gateway`、`30-discovery` | 从公网主机连不到家里；管理接口只在本机 |
| P1 中转 | `40-relay-server`、`50-relay-agent` | `--at public` 通过；下载大文件时聊天不卡；按日志里的 `rejected` 校准限额 |
| P2 安卓真机 | 新版 App 在指定测试机上登记 | 设备证书与指纹解锁可用。老板的日用手机不用来测试 |
| P2b 桌面端 | 新版桌面端在 Windows 真机上登记 | 系统钥匙串、三条路线、重启后仍登录 |
| P3 网关 | `20-gateway` 加一台已登记的设备 | 聊天、图片、大文件、断点下载正常；吊销后立即断开 |
| P4 Tailscale 与局域网 | `60-tailnet-test`，再到 `80-front-door` | 13084 上来源地址真实；正式切换的中断时间有记录 |
| P5 发现、更新、诊断 | `30-discovery` | `--at lan` 通过；更新能下载，诊断能上报 |
| P6 SSH | `90-ssh` | 没有证书时 sshd 日志里没有记录；有证书能登录；吊销后 5 秒内断开 |
| P7 手机全流程 | 第 5 节 | 三条路线来回切换，回家后切回局域网 |
| P7b 桌面端全流程 | 第 5 节，Windows、macOS、Linux 安装包 | 安装、升级、登录、切换、吊销都正常 |
| P8 frp 下线 | `95-frp-down` | 7000 连不上；没有人还依赖 frp |

P3 和 P4 用真实 dsh 时，正在用的 13080 直到 `80-front-door` 才会改变。

证据目录是 0700、文件 0600，只有检查项、结论和时间。手工记录的证据也放在这里，写入前去掉地址、token 和动态码。

## 8. 日常运维

**服务证书。** 每天自动检查，剩余不足 90 天就续期，各服务不用重启。手动查看：

```sh
dsh-access certs status --dir ~/.config/dsh-access/certs --ca ~/.dsh/tls/root-ca.pem --host <规范主机名>
```

提示「该续期了」说明定时器没有正常工作，看 `journalctl --user -u dsh-access-renew`。

**中转证书。** 有效期 2 年，不自动续。到期前按 `tools/dsh-relay/RUNBOOK.md` 第 2 节重签，再重新执行 `40-relay-server` 上传。

**dsh-web 自己的证书。** 由原有的 `dsh-web-tls-renew` 续期，不归本工具管。**它续期时会自动重启 dsh-web**，预计在 2028 年 11 月前后，要提前安排。

**更换 LAN CA。** 先确认所有设备的安装包都内置了备用根，再用备用根签发新的服务证书。

**升级网关。** 重新构建到程序目录、重新生成步骤脚本，再执行：

```sh
sha256sum <程序目录>/dsh-authgw      # 与构建时记录的值比对，不要直接照抄
./20-gateway.sh upgrade <新程序的 SHA-256>
./20-gateway.sh upgrade-rollback     # 需要时回到上一版
```

- 升级要求网关已部署、正在运行，04:00 到 08:00 不执行。SHA-256 不符、新程序跑不起来或读不出 `state.json` 的 schema 时，什么都不改。SHA-256 只管程序；单元文件的变化要自己先比对。
- 每次升级前都另存上一版，连续升级就从最近一次开始逐次撤销。撤销只换回程序和单元，不动 `state.json`，升级后登记或吊销的设备都保留。
- 升级失败后用 `upgrade-rollback`，**不要用 `rollback`**：后者是整步卸载。网关已经停了也能撤销。
- 升级后 `state.json` 的 schema 变了就不能撤销，因为旧程序读不了新数据。
- 旧格式的保存不影响升级和撤销升级，但整步 `rollback` 仍会拒绝。
- 程序或单元变了以后再执行 `run` 会被拒绝，要用 `upgrade`。

其他步骤没有升级操作。

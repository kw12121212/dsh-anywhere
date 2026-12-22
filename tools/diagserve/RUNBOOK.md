# diagserve 对外入口手册

> 状态：初版代码，**未部署**。老板确认「开始」之前，不要执行第 2 节以后的任何步骤。

## 1. 四个入口

| 入口 | 谁用 | 需要什么 | 能做什么 |
|---|---|---|---|
| `127.0.0.1:18791` | 本机命令、巡检、发版脚本 | 在本机 | 全部管理接口，与以前一样 |
| `<局域网IP>:18791` HTTPS | 家里 Wi-Fi 的设备 | 读发现内容不需要；其余要设备证书 | 发现、更新下载、诊断上报 |
| `127.0.0.1:18792` HTTPS | dsh-relay agent | 设备证书，加上 agent 写的来源地址头 | 同上 |
| `127.0.0.1:18793` HTTP | `tailscale serve` | 无，**全靠 Tailscale ACL** | 同上 |

管理接口（问题列表、改状态、导入、健康检查）只在第一个入口。在 tailnet 或局域网上看问题列表的旧用法会失效，改在本机执行 `diagserve list`。

不带对外参数启动时，只有第一个入口。

## 2. 启用

前提，缺一不可：

- `dsh-authgw` 已部署，并且有 `~/.config/dsh-authgw/export/devices.json`；
- Tailscale ACL 已禁止公网中转主机访问家里，并从那台主机实测连不上；
- 服务端证书包含规范域名，有效期不超过 800 天。

步骤：

1. 防火墙：Windows 与 Hyper-V **两道**都放行局域网到 TCP 18791。
2. 停掉占用 `<局域网IP>:18791` 的 `dsh-lan-discovery.socket`。地址被占时服务每 5 秒重试，其他入口不受影响。
3. 安装 `deploy/diagserve-public.conf`，填好尖括号，然后：
   ```sh
   systemctl --user daemon-reload && systemctl --user restart diagserve
   journalctl --user -u diagserve -n 20 -o cat   # 应有「局域网入口已打开」
   ```
4. 把 tailnet 的 18791 从管理入口改到 Tailscale 入口：
   ```sh
   sudo tailscale serve --bg --https=18791 http://127.0.0.1:18793
   ```

参数不完整或证书与域名不符时，服务报错退出，更新与诊断也会一起停。先用同样的参数在别的端口试跑，或准备好第 5 节的回退命令。

## 3. 验收

```sh
H=<规范域名>; CA=<LAN CA.pem>; LAN=<局域网IP>
curl --cacert $CA --resolve $H:18791:$LAN https://$H:18791/api/discovery/v1                                   # 200，三条路线
curl -o /dev/null -w '%{http_code}\n' --cacert $CA --resolve $H:18791:$LAN https://$H:18791/dsh-updates/latest.json   # 401
curl -o /dev/null -w '%{http_code}\n' https://$H:18791/api/diagnostics/issues                                 # 经 tailnet，404
curl -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18791/api/diagnostics/issues                           # 本机，200
```

## 4. 错误码

| 状态 | `code` | 含义与处理 |
|---|---|---|
| 401 | `device_certificate_required` | 局域网入口没有出示设备证书 |
| 403 | `device_revoked`、`device_expired`、`device_unknown` | 回家重新登记；**不要换路线重试**（更新可改走 Tailscale） |
| 404、412、416 | `not_found`、`precondition_failed`、`range_not_satisfiable` | 文件不存在，或续传条件不符；从头下载 |
| 503 | `device_list_unavailable` | 设备名单读不到或内容不合格，检查 `dsh-authgw` 的导出目录；不会沿用旧名单 |
| 429 | `too_many_requests` | 按 `Retry-After` 等待 |

公网中转入口没有证书时，TLS 直接失败，没有状态码。

限额，按来源地址：请求攒 120 次、每秒恢复 5 次；上报攒 30 次、每 2 秒恢复 1 次；同时下载安装包每来源 3 个、每个入口共 8 个，清单与校验文件不占名额。Tailscale 入口看不到真实来源，全部请求共用一份。

## 5. 回退

```sh
sudo tailscale serve --https=18791 off      # 先断开 tailnet
rm ~/.config/systemd/user/diagserve.service.d/public.conf
systemctl --user daemon-reload && systemctl --user restart diagserve
```

再启动 `dsh-lan-discovery.socket`。**不要**把 tailnet 直接指回管理入口，除非确认 ACL 仍然禁止公网中转主机访问。

## 6. 升级检查

- `dsh-authgw` 的名单格式必须仍是 `dsh-devices/1`，否则需要证书的请求全部返回 503。
- `latest.json` 由发版脚本改名替换；安装包是直接复制进来的，平时靠文件名里的版本号避免覆盖。同一版本要重发时，先确认没有设备在下载：边覆盖边下载会收到新旧混合的内容（客户端校验哈希时会发现）。
- `proxyproto.go` 与 `tools/dsh-authgw/proxyproto.go` 必须逐字一致，测试会检查。

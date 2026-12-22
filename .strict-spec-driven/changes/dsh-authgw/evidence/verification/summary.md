# 验证摘要

## 红基线
提交 `533155fc`（只有测试、没有实现）在 /tmp 克隆中 `go test ./...`：退出 1，编译失败，缺 `running`、`controlRequest` 等。

## 定向（被测提交 9bed21e0）
- `go vet ./... && go test -race -count=1 ./...`：退出 0，`ok dsh-authgw 15.807s`；覆盖率 85%
- 登记相关用例 12 进程并发、每进程 6 轮：0 失败。首轮压测曾暴露测试自身的端口冲突，已修
- 模糊测试 FuzzProxyHeader、FuzzPathPolicy 各 10 秒：退出 0
- `GOOS=windows go vet`：退出 0

## 真实 dsh 冒烟
在独立网络命名空间（`unshare -rnm`，里面的 127.0.0.1 与本机隔离）中，用真实二进制起：
包装命令 → 隔离的 dsh 0.3.0-rc.1（临时 DSH_HOME） → 网关 → dsh-relay server 与 agent。没有连接现网 dsh-web。

```
launch_file=600 redacted=1 leaked=0
本机公钥指纹：7523 CC38 2379 3C4E      ← 电脑一侧
公钥指纹：7523 CC38 2379 3C4E          ← 家里终端一侧
== via 192.168.77.1（局域网）
before_login api=401   login=200   index=200 bytes=49543 <title>DeepSeek Harness
token_root=400   connect=400   HTTP/1.1 101 Switching Protocols
== via 127.0.0.2（经公网中转）
before_login api=401   login=200   index=200 bytes=49543 <title>DeepSeek Harness
token_root=400   connect=400   HTTP/1.1 101 Switching Protocols
无证书：tlsv13 alert certificate required
dsh_down=502 t=0.018909
{"code":"device_revoked",...} after_revoke=403
ssh_allow_lines=0
token_in_logs=0
```
指纹为一次性测试密钥，已销毁。

## 完整回归
- 第一次：退出 1。vitest 2065 条全过；e2e 211 过、1 败：`e2e/pixel-town-map.spec.ts:455` 要求动画 450 毫秒内完成，实测 480 毫秒。本 change 没有改动 src、e2e、scripts、android；失败时机器负载约 4，有其他会话在运行。断言未放宽。
- 第二次：见 full-regression.log。

## 未验证
- 没有在 GAMEPC 上部署；没有手机、桌面端真机
- `tailscale serve --tcp --proxy-protocol=2` 的实际头格式没有实测，只按规范实现（接受附加字段）
- WSL mirrored 模式下，局域网入口看到的来源地址是否为真实设备地址，要部署时确认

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

# 审核后第二轮

## 红基线
11 项新测试（HEAD 401、慢 401、退出断流、证书切换写失败、导出失败、CA 提示、权限、限流上限、enroll 命令、返回证书不符、网段）在旧实现上逐个运行，全部退出 1。

## 真实 dsh 冒烟查出的新问题
假 dsh 原先按「页面 401 以 `dsh web authentication required` 开头」实现，与真实 dsh 0.3.0-rc.1 不符：未登录时首页返回整页 HTML，其他地址返回 `unauthorized`。结果是登录失效后打开首页，用户会看到 dsh 自己的登录页。
改为用固定需登录地址判断登录是否失效，不看正文；假 dsh 已改成与实测一致。先改测试（旧实现退出 1），再改代码。

隔离网络里重跑全链路，并三次把存盘的 dsh 登录改坏后重启网关：
```
enroll_exit=0（--code - 从标准输入读）   两侧指纹一致
两条路：login=200   index=200 bytes=49543   token_root=400   connect=400   101 Switching Protocols
head_index=200
head_after_broken_login=200
broken2_get_index=200 bytes=49543
broken3_api=404（dsh 上不存在的接口，说明登录已恢复）
upstream_logins=4（首次 1 次 + 改坏 3 次）
dsh_down=502 t=0.017243   after_revoke=403   ssh_allow_lines=0   token_in_logs=0
```

## 定向与完整回归
- `go vet ./... && go test -race -count=1 ./...`：退出 0（24.9s）；两项模糊测试各 10 秒退出 0
- 变异 29 项全红，见 mutations.md
- 完整回归一次通过，退出 0：vitest 2102、e2e 216、BUILD SUCCESSFUL、4 个 Go 工具 ok（被测提交 ee65cb8c，基于 dev 25ee4aa1；日志已由第三轮的替换）

# 第二轮复审后（第三轮）

- 阻塞项：证书切换写失败只撤回内存。先补 TestCertificateSwitchRollsBack、TestFailedWritesLeaveNoTrace，各含「名单写不进」「状态写不进」两种情况，写失败后立即比对三个文件并重启验证；旧实现上都退出 1，改后退出 0
- 登录检查改为三种结果：401 失效、404 有效、其他 502。旧实现上 200、302、403、500、503 五种都没有返回 502
- 过期证书留在名单、enroll 提交内容不含私钥：行为原本就对，只补断言
- `go vet ./... && go test -race -count=1 ./...`：退出 0（23.2s）；变异 9 项全红
- 真实 dsh 冒烟重跑，结果与第二轮相同：head_after_broken_login=200、broken2_get_index=200、upstream_logins=4、dsh_down=502、after_revoke=403、token_in_logs=0
- 完整回归一次通过，退出 0：vitest 2102、e2e 216、BUILD SUCCESSFUL、4 个 Go 工具 ok，见 full-regression-review-round.log（被测提交 3ed56f4c，基于 dev 8b8864d9）

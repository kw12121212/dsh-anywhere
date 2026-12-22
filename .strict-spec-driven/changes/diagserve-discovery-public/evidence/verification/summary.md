# 验证摘要

## 红基线
提交 `9aa546ab` 只有测试、没有实现：`go vet .` 失败，`undefined: publicConfig`。

## 定向（被测提交 10144123）
- `go vet ./... && go test -race -count=1 ./...`：退出 0（32.9s），覆盖率 77.8%（含原有代码）；`GOOS=windows go vet .` 退出 0
- 模糊测试 FuzzPublicPath 10 秒：退出 0
- 变异 34 项全红，见 mutations.md

## 三个工具串联冒烟
在独立网络命名空间里用真实二进制起 dsh-authgw、dsh-relay server 与 agent、diagserve，用 `onboard` + `enroll` 登记一台设备。没有连接现网服务，没有使用真实诊断数据。

```
== 局域网
{'diagnostics': ['lan=192.168.77.1:18791', 'relay=47.99.94.61:18791', 'tailscale=home.test:18791'], 'dsh': ['lan=192.168.77.1:13080', 'relay=47.99.94.61:13080', 'tailscale=home.test:13080'], 'updates': ['lan=192.168.77.1:18791', 'relay=47.99.94.61:18791', 'tailscale=home.test:18791']}
== via 192.168.77.1
/api/discovery/v1 nocert=200 cert=200
/dsh-updates/latest.json nocert=401 cert=200
/api/diagnostics/issues nocert=401 cert=404
apk=200 t=0.056510
same
dotdot=404 redirect=[]
post_empty=400
== via 127.0.0.2
/api/discovery/v1 nocert=000 cert=200
/dsh-updates/latest.json nocert=000 cert=200
/api/diagnostics/issues nocert=000 cert=404
apk=200 t=0.078732
same
dotdot=404 redirect=[]
post_empty=400
== tailscale 入口
/api/discovery/v1=200
/dsh-updates/latest.json=200
/api/diagnostics/issues=404
/healthz=404
== 管理入口
/healthz=200
/api/diagnostics/issues=200
/api/discovery/v1=200
{"issues":[],"next_cursor":""}
已吊销 6745e9af15e70ade，断开 0 条连接，会话已注销
device_revoked
 192.168.77.1=403
device_revoked
 127.0.0.2=403
revoked_lan_discovery=200
"entry":"relay","method":"POST","route":"reports","status":400,"duration_ms":0,"source":"127.0.0.1","device_id":"6745e9af15e70ade"
"entry":"relay","method":"GET","route":"updates","status":403,"duration_ms":0,"source":"127.0.0.1","device_id":"6745e9af15e70ade"
```
`nocert=000` 表示 TLS 阶段就失败，没有收到 HTTP 响应。

## 完整回归
一次通过，退出 0：vitest 2102、e2e 216、BUILD SUCCESSFUL、4 个 Go 工具 ok，见 full-regression.log。分支基于已归档、待合入的 dsh-authgw（9f78ec4f），其下是 dev 8b8864d9。

## 未验证
- 没有在 GAMEPC 上部署；没有手机、桌面端真机
- `tailscale serve` 转发到 18793 没有实测，只直接访问了该端口
- WSL mirrored 模式下，局域网入口看到的来源地址是否为真实设备地址
- 限额是估计值，没有用真实客户端流量校准

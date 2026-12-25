# 验证摘要

## 红基线
提交 `eeb8fe13` 只有测试与共享向量：compileTestKotlin 失败，`Unresolved reference`（TlsTrust、DirectConnector 等）。

## 定向（被测提交 097f368b）
- android/core 全部 JUnit：用例总数与失败数为 1458 0（取自测试报告）；原有测试文件一个没改
- 新增 34 个用例，用真实 TLS 握手与可控拨号（超时、拒绝、错证书、延迟）
- 变异 38 项全红，见 mutations.md
- `android/gradlew -p android :app:compileDebugKotlin`：退出 0；App 源码没有改动。没有出包，没有安装

## 与真实服务互通
在独立网络命名空间里起真实的 dsh-authgw、dsh-relay、diagserve，用本 change 的代码在 JVM 上直接连接；设备证书由 onboard + enroll 签发。没有接触现网。试跑程序不入库。

```
== 在家
discover -> FETCHED dsh=[LAN, RELAY, TAILSCALE]   [161 ms, dsh=RouteStatus(phase=IDLE, route=null), 发现=LAN]
dsh -> HTTP 200 {"authenticated":false,…  [17 ms, dsh=RouteStatus(phase=CONNECTED, route=LAN), 发现=LAN]
update -> HTTP 200 {"version_name":"1.0.0"}  [9 ms, dsh=RouteStatus(phase=CONNECTED, route=LAN), 发现=LAN]
局域网：地址已删除
== 离家（收到网络变化通知）
dsh -> HTTP 200 {"authenticated":false,…  [12 ms, dsh=RouteStatus(phase=CONNECTED, route=RELAY), 发现=null]
dsh -> HTTP 200 {"authenticated":false,…  [6 ms, dsh=RouteStatus(phase=CONNECTED, route=RELAY), 发现=null]
discover -> FETCHED dsh=[LAN, RELAY, TAILSCALE]   [10 ms, dsh=RouteStatus(phase=CONNECTED, route=RELAY), 发现=RELAY]
update -> HTTP 200 {"version_name":"1.0.0"}  [5 ms, dsh=RouteStatus(phase=CONNECTED, route=RELAY), 发现=RELAY]
== 回家，还没有通知
dsh -> HTTP 200 {"authenticated":false,…  [6 ms, dsh=RouteStatus(phase=CONNECTED, route=RELAY), 发现=RELAY]
== 回家（收到网络变化通知）
dsh -> HTTP 200 {"authenticated":false,…  [7 ms, dsh=RouteStatus(phase=CONNECTED, route=LAN), 发现=null]
update -> HTTP 200 {"version_name":"1.0.0"}  [8 ms, dsh=RouteStatus(phase=CONNECTED, route=LAN), 发现=LAN]
== 吊销后
dsh -> HTTP 403 DEVICE_REVOKED  [5 ms, dsh=RouteStatus(phase=CONNECTED, route=LAN), 发现=LAN]
update -> HTTP 403 DEVICE_REVOKED  [4 ms, dsh=RouteStatus(phase=CONNECTED, route=LAN), 发现=LAN]
discover -> FETCHED dsh=[LAN, RELAY, TAILSCALE]   [4 ms, dsh=RouteStatus(phase=CONNECTED, route=LAN), 发现=LAN]
== 没有设备证书
discover -> FETCHED dsh=[LAN, RELAY, TAILSCALE]   [149 ms, dsh=RouteStatus(phase=IDLE, route=null), 发现=LAN]
dsh -> SocketException: Broken pipe  [9 ms, dsh=RouteStatus(phase=CONNECTED, route=LAN), 发现=LAN]
update -> HTTP 401 DEVICE_CERTIFICATE_REQUIRED  [11 ms, dsh=RouteStatus(phase=CONNECTED, route=LAN), 发现=LAN]
```
- 离家用「删除局域网地址」模拟，连接立即失败；「没有任何响应」的情形由单测覆盖（约 0.8 秒后启动公网中转）
- 没有设备证书时直接连 dsh，对方在握手后断开，得到的是普通连接错误，看不出原因。App 自己知道有没有登记过，应在 android-auth 里先判断，不发起连接

## 完整回归
被测提交 2fe4ea8a，一次通过，退出 0：vitest 2102、e2e 216、BUILD SUCCESSFUL、4 个 Go 工具 ok，见 full-regression.log。分支叠在已归档、待合入的 C2、C3 之上，其下是 dev 8b8864d9。

## 架构师复审后的修正
- 红：`bf80de83`，33 个定向用例中 3 个失败（routeAbandonedBeforeItStartsNeverDials、statusIsReportedInOrder、rejectsWholeDocument）
- 绿：`9129e398`，core 1460 个用例、0 失败；`:app:compileDebugKotlin --rerun` 退出 0
- 变异 42 项全红（见 mutations.md 末节）
- 两条技术标准收窄到本 change 范围，规格 one-line-config、discovery-cache、sticky-route 按实际行为补全（`2fe4ea8a`）
- 「与真实服务互通」没有重跑：这次改动只涉及已放弃路线的启动、状态通知顺序与发现内容的一项新拒绝条件，由上面的单测覆盖

## 未验证
- 真机：Android 的 TLS 实现、Keystore 私钥、Wi-Fi 与蜂窝切换
- 经内嵌 Tailscale 节点的真实连接与公共证书

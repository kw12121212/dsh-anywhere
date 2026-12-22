# 验证摘要

## 红基线
- 首个测试提交只有测试与共享向量，compileTestKotlin 失败（DeviceEnrollment、GatewaySession、Totp 等未定义）；Go 侧 TestSharedDeviceVectors 直接通过，证明向量与网关一致
- 联调发现两处缺陷，先提交红测试再修（364ab8ee）：手机显示的指纹写法与电脑不同；吊销后本机还留着旧会话，登录误报成功

## 定向（被测提交 3ba1df48）
- android/core：1494 个用例，0 失败；新增 34 个
- `go test -run TestSharedDeviceVectors -count=1 .`：退出 0
- 变异 51 项全红，见 mutations.md
- `:app:compileDebugKotlin --rerun`：退出 0。没有出包，没有安装
- `:app:lintDebug`：退出 1，两条错误都是原来就有的（AppGraph.kt 的 getLongVersionCode、app_name 缺英文），DeviceKeystore.kt 没有任何告警

## 与真实网关、真实 dsh 联调
在独立网络命名空间里起真实的 dsh（隔离目录）与 dsh-authgw，用本 change 的 core 代码在 JVM 上登记和登录；私钥与加密用 JDK 软件实现代替手机安全区。换证一段用临时编译的网关，只把换证窗口从 60 天放宽到 400 天。没有接触现网。试跑程序不入库。

```
dsh 启动文件：600
== 还没登记
status -> GatewayException: DEVICE_UNKNOWN  [17 ms，累计确认 0 次]
== 家里按 n
   手机显示指纹 F64E 1586 0522 C92D
   电脑显示 公钥指纹：F64E 1586 0522 C92D
enroll dsh1;origin=https://h -> EnrollException: DECLINED  [217 ms，累计确认 0 次]
== 家里按 y
   手机显示指纹 5AF2 35B7 0494 95A6
   电脑显示 公钥指纹：5AF2 35B7 0494 95A6
enroll dsh1;origin=https://h -> 已登记并登录  [148 ms，累计确认 1 次]
get / -> HTTP 200 49543 字节，家里给出的原因=null  [52 ms，累计确认 1 次]
get /api/nope -> HTTP 404 9 字节，家里给出的原因=null  [11 ms，累计确认 1 次]
status -> authenticated=true renewDue=false  [7 ms，累计确认 1 次]
login -> 已登录  [0 ms，累计确认 1 次]
== 退出后立即再登录（同一时间步不重复提交，最多等 30 秒）
logout -> 家里已确认=true  [9 ms，累计确认 1 次]
get /api/x -> HTTP 401 66 字节，家里给出的原因=LOGIN_REQUIRED  [5 ms，累计确认 1 次]
login -> 已登录  [13 ms，累计确认 2 次]
== 家里注销全部会话
已注销 1 个会话
get /api/x -> HTTP 401 66 字节，家里给出的原因=LOGIN_REQUIRED  [6 ms，累计确认 2 次]
status -> authenticated=false renewDue=false  [5 ms，累计确认 2 次]
login -> 已登录  [13 ms，累计确认 3 次]
== 换证（临时网关，换证窗口放宽到 400 天）
status -> authenticated=true renewDue=true  [8 ms，累计确认 3 次]
renew -> 换证=true 证书 01F6 E69F 72 -> D08A 68B2 C2  [33 ms，累计确认 3 次]
get / -> HTTP 200 49543 字节，家里给出的原因=null  [12 ms，累计确认 3 次]
ID                设备名    状态  SSH  证书到期        最近使用              会话
910134ce3482c1ea  phone  有效  否    2027-12-22  2026-12-22 18:33  1
== 吊销
已吊销 910134ce3482c1ea，断开 0 条连接，会话已注销
get /api/x -> HTTP 403 93 字节，家里给出的原因=DEVICE_REVOKED  [9 ms，累计确认 3 次]
login -> GatewayException: DEVICE_REVOKED  [4 ms，累计确认 3 次]
renew -> GatewayException: DEVICE_REVOKED  [5 ms，累计确认 3 次]
== 泄露检查
吊销后手机里的会话：[]
gw.log 里 code/cookie 字样：4
```
最后一行的 4 处命中都是日志里的错误码字段（"code":"device_revoked"），不是动态码或会话。

## 完整回归
- 第一次退出 1：e2e 215 通过、1 失败，`pixel-player-avatar.spec.ts:291`（桌面端像素小镇，等人物走到座位旁的提示超过 5 秒）。本分支没有改 src 与 e2e；这条单独重复 12 次全过，在 C4 和 1.24.3 的完整回归里也通过，判断为偶发超时，没有找到更具体的原因，没有改动它
- 第二次同一提交、不做任何改动：退出 0，vitest 2102、e2e 216、BUILD SUCCESSFUL、4 个 Go 工具 ok，见 full-regression.log

## 第一次审核后（被测提交 a2eac61b）
- 红：两处阻塞项与几处非阻塞项共 6 个用例先失败；修正后 android/core 1498 个用例，0 失败
- 变异 56 项全红，见 mutations.md
- Android 9 与 12 模拟器上的仪器测试与真实网关联调全部通过，见 device.md
- 完整回归一次通过，退出 0（20:49–21:01）：vitest 2102、e2e 216、BUILD SUCCESSFUL、4 个 Go 工具 ok（没有改动，用的缓存结果）。当时的日志已被后一次替换
- 上文与真实 dsh 的 JVM 联调是第一次送审前做的，没有重跑

## 第二次审核后（被测提交 93f7c715）
- 旧登记读不出（文件损坏或私钥丢失）时重新登记，旧会话文件原来没有删。先补测试确认失败，再改条件
- android/core 1499 个用例，0 失败；改动处的变异见 mutations.md 末节
- 完整回归一次通过，退出 0（21:14–21:27）：vitest 2102、e2e 216、BUILD SUCCESSFUL、4 个 Go 工具 ok（缓存结果），见 full-regression.log
- 设备验证没有重跑：这次只改了一个条件，不涉及 Keystore、确认界面与网络

## 未验证
见 device.md。真机验证等老板确认「开始」。

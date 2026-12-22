# 设备验证（模拟器，被测提交 a2eac61b）

Chief 2026-12-22 同意在本机的 Android 模拟器上验证。没有碰老板的手机：它一直插在电脑上，所有命令都写明模拟器序列号。Android 12 用现有的 api31 模拟器，以只读方式启动，改动不保留；Android 9 用临时下载的官方镜像，放在临时目录。

- DeviceKeystoreTest：真实 Keystore 与系统确认界面，10 条
- android-sign-in-check.sh：手机端用 Keystore 私钥，对隔离网络命名空间里真实的 dsh-authgw 走完登记、首次登录、换证、退出、重新登录、吊销。dsh 是最小替身，网关只把换证窗口从 60 天放宽到 400 天

## 结果
```
install Success
install Success
## Android 12（emulator-5584，google/sdk_gphone64_x86_64/emulator64_x86_64_arm64:12/SE1A.220826.008/10564458:userdebug/dev-keys）
### DeviceKeystoreTest
Time: 106.079
OK (10 tests)
### android-sign-in-check pin
指纹：电脑 8B16 1265 5008 C704，手机 8B16 1265 5008 C704
TLS TLSv1.3 TLS_AES_128_GCM_SHA256
work.keepwriting.dshanywhere.SignInWithGatewayTest:.
Time: 15.022
OK (1 test)
exit 0
### android-sign-in-check --old-way
指纹：电脑 80CD 7CBE 22FF AF19，手机 80CD 7CBE 22FF AF19
TLS TLSv1.3 TLS_AES_128_GCM_SHA256
work.keepwriting.dshanywhere.SignInWithGatewayTest:.
Time: 25.584
OK (1 test)
exit 0
已录指纹 "count":1
### android-sign-in-check --finger
指纹：电脑 26F6 58EF AD31 78D1，手机 26F6 58EF AD31 78D1
TLS TLSv1.3 TLS_AES_128_GCM_SHA256
work.keepwriting.dshanywhere.SignInWithGatewayTest:.
Time: 26.533
OK (1 test)
exit 0
"accept":0 "acceptCrypto":2

install Success
install Success
## Android 9（emulator-5586，Android/sdk_phone_x86_64/generic_x86_64:9/PSR1.180720.012/4923214:userdebug/test-keys）
### DeviceKeystoreTest
Time: 83.201
OK (10 tests)
### android-sign-in-check pin
指纹：电脑 1E78 461F 1EBF 3582，手机 1E78 461F 1EBF 3582
TLS TLSv1.2 TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256
work.keepwriting.dshanywhere.SignInWithGatewayTest:.
Time: 17.044
OK (1 test)
exit 0
已录指纹 "count":1
### android-sign-in-check --finger
指纹：电脑 D693 E83A 085C 0B89，手机 D693 E83A 085C 0B89
TLS TLSv1.2 TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256
work.keepwriting.dshanywhere.SignInWithGatewayTest:.
Time: 28.217
OK (1 test)
exit 0
"accept":16 "acceptCrypto":0
```
- 两个系统上，设备证书认证都成立：Android 9 协商到 TLS 1.2，Android 12 是 TLS 1.3
- pin 是锁屏密码确认，--finger 是指纹确认（模拟器的模拟指纹），--old-way 是在 Android 12 上按旧系统的方式确认
- Android 9 最后一行的指纹接受次数是 16，不等于确认次数：脚本每秒触碰一次，计数包含其他界面接受的触碰，具体是哪个界面没有查。确认次数以测试里的断言为准（登记一次、重新登录一次）

## 发现并修正的缺陷
Android 9 上移除锁屏后，旧的动态码密钥仍在，但一取就抛 UnrecoverableKeyException（Key blob corrupted）；Android 12 上是 KeyPermanentlyInvalidatedException。原实现只认后一种，在 Android 9 上登录只报「失败」，重新登记也一直失败。修正前 Android 9 的 DeviceKeystoreTest 9 条里失败 5 条，其中 1 条是测试没考虑「确认后 10 秒内有效」；修正后 10 条全过。

## 没有验证
- 真机：安全芯片里的 Keystore、厂商改过的确认锁屏界面（Redmi Note 5 是 Android 9）
- Android 8、10、11、13 及以上
- 确认界面打开时 App 被系统回收

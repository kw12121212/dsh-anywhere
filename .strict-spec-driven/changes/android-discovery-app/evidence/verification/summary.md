# 验证摘要（被测提交 d8fbae34）

- 红基线：首个测试提交只有测试，compileTestKotlin 失败（HomeAccess、QrScan、DiagDelivery 未定义）
- android/core：1522 个用例，0 失败；新增 23 个
- 变异 36 项全红，见 mutations.md
- 模拟器：Android 9 与 12 走界面，见 device.md
- `:app:lintDebug`：退出 1，两条错误都是原来就有的（AppGraph.kt 的 getLongVersionCode、app_name 缺英文），新文件没有告警
- 根证书注入：没有文件时正常构建，绑定不可用；指定的文件里没有证书、或混入私钥时构建失败
- 完整回归一次通过，退出 0（22:51–23:04）：vitest 2102、e2e 216、BUILD SUCCESSFUL、4 个 Go 工具 ok，见 full-regression.log
- 安装包（debug）从 106.5 MB 增加到 114.4 MB，来自 CameraX

模拟器上发现并修正的问题
- 粘贴框会显示注册码，也可能被输入法记住：改成密码型输入框
- 绑定途中界面重建会回到主页，看不到进度：改为回到绑定页
- 检查更新失败时显示的是内部错误文字：改成「连不上家里」等说明

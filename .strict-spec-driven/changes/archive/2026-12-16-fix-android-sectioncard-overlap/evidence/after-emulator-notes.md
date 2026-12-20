# 2026-12-16 API 31 模拟器日程页修复后验证（码农）

环境：Windows 侧 `emulator.exe -avd api31 -no-window -no-audio -no-boot-anim -read-only -no-snapshot`（API 31 / x86_64，1080x2400；只读启动，不落盘镜像改动）；
adb 用 `-s emulator-5554`；mock 重启 `/tmp/spg-mock/mock-dsh-server.mjs --port 13089 --manage`（默认 5 条任务），`adb -s emulator-5554 reverse tcp:13089 tcp:13089`。
安装同一修复 debug APK（android/app/build/outputs/apk/debug/app-debug.apk，versionName 1.22.0 / versionCode 12200），经「概览 → 定时任务」打开日程页。

观察（截图与 uiautomator dump --compressed）：
- 研究主管分组 2 条（每日简报、纽约收市周报）独立成行；bounds 分别 [74,495][234,553] 与 [74,918][314,976]，不叠压。
- 运维值班分组 2 条（一次性过期提醒、历史归档任务）独立成行；bounds [74,1467][354,1525] 与 [74,1840][314,1898]，不叠压。
- 群聊：项目群单任务（集群健康巡检）正常（见底部截图）。
- 证据：after-emulator-schedules-top.png、after-emulator-schedules-bottom.png、after-emulator-schedules-ui-dump.xml。

口径：API 31 / x86_64 与原机 arm64（Android 9 / API 28）不同，逻辑验证有效、渲染路径有差异；叠压根因是 Compose Box 语义，两平台同一共享 SectionCard 修复均生效。

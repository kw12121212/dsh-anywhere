# 2026-12-16 日程页叠压修复后验证（码农）

设备：Redmi Note 5 427076ea（Android 9 / API 28，1080x2160）
安装包：fix/android-sectioncard-overlap worktree 构建的 debug APK（versionName=1.22.0 / versionCode=12200，DEBUGGABLE），
`adb -s 427076ea install -r android/app/build/outputs/apk/debug/app-debug.apk` 退出 0。
mock：/tmp/spg-mock/mock-dsh-server.mjs --port 13089 --manage（默认 5 条任务），adb reverse tcp:13089 tcp:13089。

验证路径：经典界面 → 概览 → 团队 → 定时任务。
结果（修复后截图与 dump）：
- 研究主管分组 2 条（每日简报、纽约收市周报）各自独立成行，bounds 分别 [77,519][245,581] 与 [77,966][329,1028]，不叠压。
- 运维值班分组 2 条（一次性过期提醒、历史归档任务）独立成行，bounds [77,1545][371,1607] 与 [77,1939][329,2001]，不叠压。
- 群聊：项目群单任务（集群健康巡检）正常显示。
- 暂停/恢复/删除按钮随各自任务成行显示，不再叠在同一位置。

证据文件：
- after-redmi-schedules-top.png（顶部：研究主管 2 条 + 运维值班第 1 条）
- after-redmi-schedules-bottom.png（下滑：纽约收市周报、运维值班 2 条、群聊单任务）
- after-redmi-schedules-ui-dump-top.xml / after-redmi-schedules-ui-dump.xml（uiautomator dump --compressed）

# 2026-12-16 日程页叠压复现记录（架构师，修复前）

设备：Redmi Note 5 `427076ea`（Android 9 / API 28，1080x2160，density 440）
版本：work.keepwriting.dshanywhere versionName=1.20.0 / versionCode=12000 / firstInstallTime=2026-12-03 16:45:04（`dumpsys package`，2026-12-16 17:07 与 17:33 两次核验）
说明：老板截图（17:04，状态栏 61%）不是这台红米（红米当时电量 100%、离线、像素办公室）；但 1.20.0 至 1.22.0 的 SchedulePages.kt / SettingsUi.kt 与 dev 一致（`git diff v1.20.0 dev -- android/.../SchedulePages.kt android/.../ui/components/SettingsUi.kt` 为空），缺陷是代码级布局语义，与设备/版本无关。

## 准备
- mock 临时副本：`/tmp/spg-mock/`（`scripts/mock-dsh-server.mjs` 及其 mock 模块的副本，打「任意会话」补丁：`sessions.has = () => true`、`sessionCookie` 返回 `'redmi-any'`；`--port 13089 --manage`，仓库外临时副本，未改仓库内脚本）
- `adb -s 427076ea reverse tcp:13089 tcp:13089`（手机已保存地址 `http://127.0.0.1:13089/`，未改配置）
- App 启动后进入像素办公室；点「返回经典界面」切到经典界面（之后经典模式保留）；像素办公室测前状态为开启
- 进入路径：主页面顶栏「概览」图标 → 概览页下滚找到「团队 → 定时任务」行 → 打开

## 复现结果（2026-12-16 17:23）
- mock 默认 5 条任务（reset()）：研究主管 2 条（每日简报 sc-1、纽约收市周报 sc-2）、运维值班 2 条（一次性过期提醒 sc-3、历史归档任务 sc-5）、群聊：项目群 1 条（集群健康巡检 sc-4）
- 观察（截图 before-redmi-schedules-garbled.png，1080x2160）：
  - 研究主管分组 2 条任务叠在同一张卡：标题「每日简报」与「纽约收市周报」逐字叠压；时间规则、下次运行/prompt、暂停/删除按钮叠在同位置
  - 运维值班分组 2 条任务叠压：「历史归档任务」与「一次性过期提醒」叠压
  - 群聊：项目群只有 1 条任务（集群健康巡检）→ 显示完全正常
  - 与老板截图现象一致：同组多任务时全部子项叠在同一原点；单任务分组正常
- UI dump（before-redmi-schedules-ui-dump.xml）确认节点存在，部分被叠压的子项不在无障碍树（重叠合并）

## 根因（代码级）
- `android/app/src/main/kotlin/work/keepwriting/dshanywhere/ui/components/SettingsUi.kt:66` `SectionCard`：`Surface(color=..., shape=..., modifier=...) { content() }`
- Material3 `Surface` 的 content 容器是 `Box`（本机 cache 中 material3 classes.jar 的 `SurfaceKt$Surface$1..4` 均调用 `BoxKt.maybeCachedBoxMeasurePolicy`），多子项直接放进 Surface 会放在同一左上角原点
- `SchedulePages.kt:174` `SectionCard { for (t in g.tasks) { Column(...) {...} } }`：同组任务全部直接作为 Surface 子项 → 叠压；单任务时看似正常
- 同因调用点：`SecretsPage.kt:184`、`ImPages.kt:83`、`ModelProviderPages.kt:134`、`ConnectorPages.kt:235`（均 `SectionCard { for ... }` 直接多子项）；`SettingsOverviewPage.kt:709`、`SettingsScreen.kt:360/551` 已用 `Column` 包裹不受影响
- 其它同型 content 容器：`UsagePages.kt:409 UsCard` 已包 `Column`，`ChatBarViews.kt:64 BarSurface` 已包 `Column`，仅 `SectionCard` 漏了 Column
- 修复：`SectionCard` 的 Surface content 内包 `Column(modifier = Modifier.fillMaxWidth()) { content() }`（单点根因修复）

## 证据文件
- `before-redmi-schedules-garbled.png` — 修复前 Redmi 日程页叠压截图（1080x2160）
- `before-redmi-schedules-ui-dump.xml` — 修复前 UI dump
- `redmi-classic-main.png` — 经典主页面（进入路径起点）
- `redmi-overview-schedules-entry.png` — 概览页「定时任务」入口
- 仓库外原始目录：`/home/wx766/Code/dsh-anywhere-diag/evidence-logs/2026-12-16-schedule-page-garble/`

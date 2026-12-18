# 2026-12-18 定时任务「暂停」二次确认真机验证（码农）

设备：Redmi Note 5 `427076ea`（Android 9 / API 28，1080x2160）。
安装包：`feat/android-schedule-pause-confirm` worktree 的 `assembleDebug` 产物（versionName 1.22.0 / versionCode 12200 / DEBUGGABLE；同 release keystore 签名，数据保留，firstInstallTime 仍 2026-12-03 16:45:04）。
mock：`/tmp/pause-mock/mock-dsh-server.mjs --port 13089 --manage`（从 `scripts/mock-dsh-*.mjs` 复制并打「任意会话」补丁：`sessions.has=()=>true`、`sessionCookie` 缺省 `'redmi-any'`），`adb -s 427076ea reverse tcp:13089 tcp:13089`；仅合成 mock 数据。
路径：像素办公室 →「返回经典界面」→ 经典主页面顶栏「概览」→ 下滚「团队 → 定时任务」→ 日程页。

验证步骤与结果（证据均为本次真机截图 / uiautomator dump / 只读 `curl http://127.0.0.1:13089/mock/schedules`）：

- a) 点进行中任务「每日简报」的「暂停」→ 弹出确认框：标题「暂停「每日简报」？」，正文「暂停后不再自动运行，可随时恢复。」，按钮「取消」「暂停」。
  - 证据：`pzc-dialog.png`、`pzc-dialog.xml`。
- b) 点「取消」→ 确认框关闭；`calls` 无 `schedule-pause`（取消前 2 次 `schedules`、取消后仍只有 `schedules`），`sc-1` status=active，列表仍显示「暂停」。
  - 证据：`pzc-after-cancel.png`、`pzc-after-cancel.xml`、`pzc-calls-after-cancel.json`（对照 `pzc-calls-before.json`）。
- c) 再点「暂停」→ 确认框点「暂停」→ `calls` 新增 1 次 `{endpoint:"schedule-pause", keys:["active","id","sessionId"]}`，`sc-1` status=paused，列表显示「已暂停」「恢复」。
  - 证据：`pzc-after-confirm.png`、`pzc-after-confirm.xml`、`pzc-calls-after-confirm.json`、`pzc-mock-log.txt`（`manage: schedule-pause sessionId,id,active ok`）。
- d) 点「恢复」→ 不弹任何确认框（dump 无对话框标题），直接发请求：`calls` 再新增 1 次 `schedule-pause`（总计 2 次），`sc-1` status 回到 active，列表恢复显示「暂停」。
  - 证据：`pzc-after-resume-final.png`、`pzc-after-resume.xml`、`pzc-calls-after-resume.json`、`pzc-mock-log.txt`。

结论：暂停需确认（取消无请求、确认才发 `active=false`），恢复直发无确认（`active=true`）；`calls` 中 `schedule-pause` 总计 2 次（取消未计入）。
口径：mock 日志只打印参数名不打印参数值，`active=false` / `active=true` 由 mock 任务状态（paused / active）与请求次数佐证；全部为合成 mock 数据，无真实凭据。

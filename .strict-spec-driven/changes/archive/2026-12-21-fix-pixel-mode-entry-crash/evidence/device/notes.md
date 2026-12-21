# 真机复现证据：进入像素办公室立即崩溃（fix-pixel-mode-entry-crash）

- 设备：Redmi Note 5 `427076ea`（Android 9 / API 28，arm64）。
- 复现步骤：原装 `1.20.0 / versionCode 12000` 保留数据，`adb -s 427076ea install -r` 覆盖升级到 `1.24.0 / versionCode 12400`（`redmi-1.24.0-install.log`：`Performing Streamed Install` / `Success`）；启动进入像素办公室即崩溃。
- 复现时间：2026-12-21 12:17（Asia/Shanghai）。

## 崩溃栈关键行（`redmi-1.24.0-entry-crash.log`）

```
FATAL EXCEPTION: main
Process: work.keepwriting.dshanywhere, PID: 9459
java.lang.ExceptionInInitializerError
    at work.keepwriting.core.PixelTownDailyNewsKt.dailyNewsDayKey(PixelTownDailyNews.kt:365)
    at work.keepwriting.dshanywhere.PixelOfficeScreenKt.PixelOfficeContent(PixelOfficeScreen.kt:481)
    at work.keepwriting.dshanywhere.PixelOfficeScreenKt.PixelOfficeScreen$lambda$0(PixelOfficeScreen.kt:190)
    at work.keepwriting.dshanywhere.PixelOfficeScreenKt.PixelOfficeScreen(PixelOfficeScreen.kt:189)
    at work.keepwriting.dshanywhere.NativeShellKt.NativeShell(NativeShell.kt:112)
Caused by: java.lang.IllegalArgumentException: Unsupported flags: 256
    at java.util.regex.Pattern.<init>(Pattern.java:1324)
    at java.util.regex.Pattern.compile(Pattern.java:975)
    at work.keepwriting.core.PixelTownDailyNewsKt.<clinit>(PixelTownDailyNews.kt:27)
```

## 根因

`android/core/src/main/kotlin/work/keepwriting/core/PixelTownDailyNews.kt:27` 的
`Pattern.compile("[\\s\\x{FEFF}]+", Pattern.UNICODE_CHARACTER_CLASS).toRegex()`
使用 `Pattern.UNICODE_CHARACTER_CLASS`（flag 256），Android 9 / API 28 的 `java.util.regex.Pattern` 不接受该 flag，`Pattern.compile` 抛 `IllegalArgumentException: Unsupported flags: 256`，`PixelTownDailyNewsKt` 类初始化失败（`ExceptionInInitializerError`）；任何进入 `PixelOfficeScreen` 的路径（启动进入像素办公室或从经典界面切换）均立即崩溃。该文件由 1.24.0 周期（`android-pixel-farm-growth`）新增，1.23.0 无此代码。

## 说明

- 证据为架构师真机复现产物（本 change 实施者仅复制到 change 目录，未改动设备数据或系统状态）。
- 两个日志文件已扫描 `ts.net`、真实主机关键字、`token=`/`Authorization`/`Bearer` 形态，0 命中；仅含崩溃栈与安装结果，无凭据/主机信息。

# T5 真机验证 notes（fix-android-collapse-hitarea，Redmi 427076ea，Android 9/API 28）

- 设备仅 `427076ea`；保留数据（未清数据/未卸载）；`firstInstallTime=2026-12-03 16:45:04` 全程不变。
- 修复前基线证据见 `../before/before-notes.md`（1.24.1 上「收起」可点节点仅 `[69,1362][211,1494]`，气泡外层 `[33,177][1003,1519]`）。

## A) 构建安装（debug）
- 环境：`JAVA_HOME=$HOME/.sdkman/candidates/java/21.0.12+1.1-tem`、`ANDROID_HOME=$HOME/Android/Sdk`、`unset ANDROID_SDK_ROOT`（首次因 shell 继承 `/mnt/c/.../Android/Sdk` 使 gomobile 找不到 linux NDK 编译器失败；按本机环境导出后重跑）。
- 命令：`node scripts/build-android-tstunnel.mts && (unset ANDROID_SDK_ROOT; export JAVA_HOME=... ANDROID_HOME=$HOME/Android/Sdk; android/gradlew -p android assembleDebug)` → 退出 0，`BUILD SUCCESSFUL in 47s`，产出 `android/app/build/outputs/apk/debug/app-debug.apk`（105900157 字节）。
- 安装：`adb -s 427076ea install -r .../app-debug.apk` → `Success`（退出 0）。
- 安装后核对：`versionName=1.24.2`、`versionCode=12402`、`firstInstallTime=2026-12-03 16:45:04`、`pkgFlags=[ DEBUGGABLE HAS_CODE ALLOW_CLEAR_USER_DATA ]`（debug 固有关，已由架构师 `/strict-spec-modify` 修正口径）；mock PID 1077804 与 `reverse tcp:13089` 正常。

## B) 经典场景（研究主管私聊）
- 清 logcat 后 monkey 启动 → MainActivity 前台，进入像素首页点「返回经典界面」（tap 907,324），点「研究主管」行（tap 300,558）。
- 折叠态（`chat-folded.xml`）：「展开全文」可点节点 Bot 行 `[69,1362][967,1494]`（宽 898px，修复前 142px），User 行 `[190,392][1011,524]`（宽 821px）。
- 展开 Bot 长消息：点折叠行右侧空白 (787,1428) → `bot-expanded.xml`：`收起 ▴` 可点节点 `[69,1362][967,1494]`（宽 898px，高 132px），与长消息文本节点 `[69,243][967,1284]`（宽 898px）等宽。
- 点收起行右侧空白 (787,1428) → 折叠态（`bot-collapsed1.png/.xml`，`收起 ▴` 消失、`展开全文` 出现）；再点折叠行右侧空白 (787,1428) 展开 → 再点 (787,1428) 收起（`bot-expanded2.xml`、`bot-collapsed2.png/.xml`），循环稳定。
- User 长消息（黑色气泡）：点折叠行右侧空白 (846,458) 展开 → `user-expanded.xml`：`收起 ▴` 可点节点 `[190,392][1011,524]`（宽 821px，高 132px；黑色气泡外层 `[154,177][1047,549]`）；点收起行右侧空白 (846,458) → 折叠（`user-collapsed.png/.xml`）；再展开（`user-expanded2.png/.xml`）再收起（`user-collapsed2.png/.xml`、`user-collapsed3.png`）均成功。

## C) 像素场景
- 经典首页点「概览」(871,154) → `overview.png/.xml`，点「像素办公室」开关 (920,569) → `pixel-home.png`（像素小镇，项目群建筑）。
- 点项目群建筑 (760,950) → 像素房间「项目群」聊天页签（`pixel-room.png`）。
- 像素房间群聊：折叠态点消息行右侧空白 (700,1810) 展开（`pixelroom-expanded.png`，可见「收起 ▴」）→ 点收起行右侧空白 (700,1840) 收起（`pixelroom-collapsed.png`，回到「展开全文」）→ 再点 (700,1810) 展开（`pixelroom-expanded2.png`，可见「收起 ▴」）。
- 像素私聊：房间「成员」页签点「研究主管·私聊」(920,1868) 进入私聊（`pixeldm-folded.png`）→ 点折叠行右侧空白 (700,1415) 展开（`pixeldm-expanded.png`，可见「收起 ▴」）→ 点收起行右侧空白 (700,1400) 收起（`pixeldm-collapsed.png`，回到「展开全文」）→ 再点 (700,1415) 展开（`pixeldm-expanded2.png`）。
- 像素场景持续动画，`uiautomator dump` 多次返回 `could not get idle state` / `null root node`，故像素场景以 screencap 逐屏与坐标点击验证，未伪造 dump；坐标均按 1080×2160 实际像素。

## D) 证据
- 本目录（change `evidence/device/after/`）与仓外 `/home/wx766/Code/dsh-anywhere-diag/evidence-logs/2026-12-21-android-collapse-hitarea/`：各步截图/XML、`final-1.24.1.png`、`final-state.txt`、`final-crash-grep.txt`、`notes.md`。
- 脱敏扫描：无真实凭据/真实主机（合成 mock 数据）。

## E) 收尾
- `adb -s 427076ea install -r -d $HOME/.local/share/dsh-diagserve/updates/DSH-Anywhere-1.24.1.apk` → `Success`（退出 0）；核对 `versionName=1.24.1`、`versionCode=12401`、`firstInstallTime=2026-12-03 16:45:04`、`pkgFlags=[ HAS_CODE ALLOW_CLEAR_USER_DATA ]`（无 DEBUGGABLE），数据保留。
- 清 logcat 后启动 App → MainActivity 前台，直接显示像素办公室主界面（`final-1.24.1.png`）；crash buffer 无本 app FATAL（`final-crash-grep.txt` 0 行）。
- `kill 1077804`（`/tmp/collapse-mock/pid`）→ mock 进程已停（`ps` 无该 node）；`adb -s 427076ea reverse --remove tcp:13089` → reverse 空；`adb -s 427076ea shell svc power stayon false` → stayon 0；`adb devices` 仅 `427076ea`（`final-state.txt`）。

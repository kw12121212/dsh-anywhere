# DSH Anywhere

多平台（Windows / macOS / Linux）桌面客户端，接入用户指定的远程 DeepSeek harness URL，在本地提供交互界面。

- 技术栈：Electron + TypeScript（electron-vite 构建，electron-builder 打包三平台安装包）。
- 远程 harness URL 与凭据只来自用户配置，不内置任何地址或密钥。

## 安装

从 [Releases](https://github.com/kw12121212/dsh-anywhere/releases) 下载对应平台的安装包：

| 平台 | 安装包 |
| --- | --- |
| Windows | `dsh-anywhere_<版本>_windows_amd64_installer.exe`（NSIS 安装器） |
| macOS | `dsh-anywhere_<版本>_macos_universal.dmg`（arm64 + amd64 通用） |
| Linux | `dsh-anywhere_<版本>_linux_amd64.deb` 或 `dsh-anywhere_<版本>_linux_amd64.AppImage` |

## 首次启动：绕过未签名警告

安装包未做代码签名与公证，首次启动会触发系统警告，属预期行为：

### macOS（原生应用，Gatekeeper）

打开 dmg 并拖入「应用程序」后，首次启动会提示「无法打开，因为无法验证开发者」。任选其一：

1. **右键打开**：在「应用程序」中对 DSH Anywhere 右键，选择「打开」，再在弹窗中确认「打开」；
2. **系统设置放行**：先双击启动一次（弹窗中点「完成」或关闭），然后打开「系统设置 → 隐私与安全性」，在底部找到关于 DSH Anywhere 的提示，点「仍要打开」。

命令行等价方式（可选）：`xattr -cr /Applications/DSH\ Anywhere.app`

### Windows（SmartScreen）

运行安装器或首次启动时，SmartScreen 可能提示「Windows 已保护你的电脑」。点击 **「更多信息」**，再点击 **「仍要运行」** 即可继续。

## 从源码构建

需要 Node.js 22+（`engines` 约束见 `package.json`）：

```bash
npm install    # 安装依赖
npm run dev    # 开发模式（electron-vite）
npm run build  # 生产构建（输出 out/）
npm run dist:win   # 打包当前版本 Windows NSIS 安装包（dist:mac / dist:linux 同理）
```

打包版本号取自 `package.json` 的 `version`（唯一版本来源），同一版本号注入应用内关于页、安装包元数据与文件名。完整回归与打包流程见 `.github/workflows/`。

## Android 客户端

`android/` 下是自成一体的 Gradle 多模块工程（`:app` 为 Kotlin + Jetpack Compose 应用，`android/core` 为纯 JVM 逻辑模块）。构建 APK 需要 JDK 17+ 与 Android SDK：

```bash
node scripts/android-keystore.mts   # 一次性：生成统一签名 keystore（~/.config/dsh-anywhere/keys/，不入库，请自行备份）
android/gradlew -p android assembleDebug   # 构建调试 APK（versionName 取 package.json，versionCode 按 MAJOR*10000+MINOR*100+PATCH 派生）
android/gradlew -p android/core test       # 只跑 core 纯 JVM 测试（无需 Android SDK）
```

debug 与 release 构建统一使用同一份专用 release keystore 签名（`DSH_KEYSTORE_PROPS` 环境变量可指向已有配置）；keystore 缺失时出包构建失败并提示生成方法。Android 构建不上 GitHub Actions；签名 APK 的本地构建与 Release 上传流程由后续变更交付（规划见 android-release）。

## macOS 原生客户端

`macos/` 下是 Swift + SwiftUI 原生客户端工程（`macos/Core` 为纯 Foundation 的 `DshCore` 包，`macos/App` 为最低支持 macOS 14 的 SwiftUI 应用）：

```bash
swift test --package-path macos/Core   # 运行纯 Foundation Core 测试（Linux / macOS 均可执行）
node scripts/macos-package.mts         # 在 macOS 上构建通用二进制（arm64 + x86_64）未签名 .app 与 .zip
```

自 macos-release-switch 起，macOS 安装包（`dsh-anywhere_<版本>_macos_universal.dmg` 与 `.zip`，各带 `.sha256`）由原生工程构建发布；Electron 打包仅覆盖 Windows 与 Linux。

**从 Electron 版迁移到原生版**：

1. 安装并打开新版 dmg（拖入「应用程序」替换或与旧版并存），首次启动按上文 Gatekeeper 步骤放行；
2. 原生版首次启动会自动从旧版 Electron 数据目录带入连接地址与诊断端点设置，但会话凭据不迁移：需要重新粘贴一次 dsh-url 完成认证；
3. 确认团队与聊天正常后，可删除旧版应用（`/Applications/DSH Anywhere.app` 的 Electron 版本）。

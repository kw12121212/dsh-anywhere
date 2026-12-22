# DSH Anywhere

多平台（Windows / macOS / Linux）桌面客户端，接入用户指定的远程 DeepSeek harness URL，在本地提供交互界面。桌面端为 DSH Office（Electron，经典版与像素办公室双模式），直接在本地渲染团队、聊天、审批与设置，不再内嵌远程网页外壳。

- 技术栈：桌面端统一为 Electron + TypeScript（经典版与像素办公室双模式），三平台安装包命名 `dsh-office_`；Android 使用 Kotlin + Jetpack Compose。
- 远程 harness URL 与凭据只来自用户配置，不内置任何地址或密钥。
- 首次启动若本机存在旧版 dsh-anywhere 配置目录（`~/.config/DSH Anywhere` 或 `~/.config/dsh-anywhere`），会只读导入其中合法的 `harnessURL`；会话凭据不迁移，需重新粘贴一次 dsh-url 完成认证。

## 安装

从 [Releases](https://github.com/kw12121212/dsh-anywhere/releases) 下载对应平台的安装包：

| 平台 | 安装包 |
| --- | --- |
| Windows | `dsh-office_<版本>_windows_amd64_setup.exe`（Electron，双模式桌面：经典版与像素办公室） |
| macOS | `dsh-office_<版本>_macos_universal.dmg`（Electron，arm64 + amd64 通用；另有 `.zip` 供自更新使用） |
| Linux | `dsh-office_<版本>_linux_amd64.deb` 或 `dsh-office_<版本>_linux_amd64.AppImage` |

旧原生 Windows 与 macOS 客户端已退役，不再随 Release 提供安装包，请改用 `dsh-office_` 三平台安装包。

## 首次启动：绕过未签名警告

安装包未做代码签名与公证，首次启动会触发系统警告，属预期行为：

### macOS（Gatekeeper）

打开 dmg 并拖入「应用程序」后，首次启动会提示「无法打开，因为无法验证开发者」。任选其一：

1. **右键打开**：在「应用程序」中对 DSH Anywhere 右键，选择「打开」，再在弹窗中确认「打开」；
2. **系统设置放行**：先双击启动一次（弹窗中点「完成」或关闭），然后打开「系统设置 → 隐私与安全性」，在底部找到关于 DSH Anywhere 的提示，点「仍要打开」。

命令行等价方式（可选）：`xattr -cr /Applications/DSH\ Anywhere.app`

### Windows（SmartScreen）

运行安装器或首次启动时，SmartScreen 可能提示「Windows 已保护你的电脑」。点击 **「更多信息」**，再点击 **「仍要运行」** 即可继续。

## 桌面端绑定家里电脑

绑定后，在家和在外都能直接使用，不用再粘贴 `dsh-url`。桌面端自动在局域网、公网中转、Tailscale 之间选路，远程页面、更新和诊断上报都走同一条带设备证书的路线。

1. 让这台电脑连着家里的网络，在家里电脑上运行 `dsh-authgw onboard --label <名称> --text`。
2. 把显示的那一行文字粘贴到桌面端首次设置页或「设置」里的「家里电脑」。
3. 核对两边的指纹，一致就在家里电脑上按 `y`。

不再使用时，在「设置」里解除绑定，并在家里电脑上运行 `dsh-authgw device revoke <设备编号>`。解除后恢复使用原来的地址；原来的登录可能需要重新粘贴带 token 的地址。

**安全说明：桌面端的保护比手机弱。**

- 设备私钥和动态码密钥加密后才写入磁盘，加密钥匙由系统保管：Windows 用当前用户的 DPAPI，macOS 用登录钥匙串，Linux 用 Secret Service（如 GNOME 钥匙串）或 KWallet。使用时会在应用内存中解开，能以你的系统账号运行的程序有可能取得它们。手机的私钥无法导出，桌面端做不到。
- 登录到期后（7 天没用，或满 30 天）会自动重新登录，不像手机那样要求按指纹。请给系统账号设置密码，并开启自动锁屏。电脑丢失时，尽快在家里电脑上吊销它。
- Linux 没有启用钥匙串时不能绑定，不会改用明文保存。
- macOS 安装包是临时签名，升级后系统可能再次询问是否允许使用钥匙串，请选择允许。

## 从源码构建

需要 Node.js 22+（`engines` 约束见 `package.json`）：

```bash
npm install               # 安装依赖
npm run dev               # 开发模式（electron-vite）
npm run build             # 生产构建（输出 out/）；绑定家里电脑需要家里根证书：DSH_HOME_ROOTS 或 ~/.config/dsh-anywhere/home-roots.pem
npm run dist:linux        # 打包当前版本 Linux AppImage / deb
npm run dist:win          # 打包当前版本 Windows NSIS 安装包（需 Windows）
npm run dist:mac:electron # 打包当前版本 macOS universal dmg / zip（需 macOS）
                          # 以上三条均经 scripts/dist.mts 调 electron-builder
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

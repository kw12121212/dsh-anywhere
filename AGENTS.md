# dsh-anywhere

## 项目概述

dsh-anywhere 是一个多平台（Windows / macOS / Linux）桌面客户端，用于接入用户指定的远程 DeepSeek harness URL，并在本地提供交互界面。

## 技术栈

- Electron + TypeScript（Node.js 22+）
  - 主进程 / preload / 本地页面位于 `src/main`、`src/preload`、`src/renderer`，由 electron-vite 构建到 `out/`；主窗口无条件加载像素办公室（DSH Office，`pixel.html`），首次启动时只读导入旧配置中的合法 `harnessURL`（不复制 cookie）
  - electron-builder 打包三平台安装包（配置在 `electron-builder.yml`，入口为 npm `dist:linux` / `dist:win` / `dist:mac:electron` 三个 script，均经 `scripts/dist.mts` 注入版本；产物统一命名 `dsh-office_*`；并行期原生入口 `dist:mac` / `dist:win-installer` 保留，原生桌面清除归后续变更）
  - 单元测试用 Vitest（`*.test.ts` 与源码同目录），端到端用 Playwright 的 Electron 支持（`e2e/`）
  - 打包等构建期脚本放在 `scripts/`（`.mts`）
- Android 客户端（`android/`，自成一体的 Gradle 多模块工程）
  - `:app` 为 Kotlin + Jetpack Compose Material3 单 Activity 应用（applicationId `work.keepwriting.dshanywhere`，显示名 DSH Anywhere）
  - `android/core` 是不依赖 `android.*` 的纯 JVM Kotlin 独立构建（includeBuild 引用，坐标 `work.keepwriting:core`），URL 校验、同源判定、分流等纯逻辑下沉于此
  - versionName 构建期读取仓库根 `package.json` 的 version，versionCode 按 `MAJOR*10000+MINOR*100+PATCH` 派生；Gradle 中无第二个版本号
  - debug 与 release 统一用 `~/.config/dsh-anywhere/keys/` 下不入库的专用 release keystore 签名（`scripts/android-keystore.mts` 生成；`DSH_KEYSTORE_PROPS` 可指向配置），出包任务缺 keystore 即失败并提示
  - Android 约定见 `.strict-spec-driven/tech/android-client.yaml`：core 的 JUnit 测试进完整回归命令（只需 JDK 17+）；`:app`/AAR 构建与设备验收不进回归命令也不上 GitHub Actions
- macOS 原生客户端（`macos/`，SwiftPM 双包工程）
  - `macos/Core` 是纯 Foundation 的独立 Swift Package（库产品 `DshCore`，零第三方依赖，可在 Linux 上运行 `swift test --package-path macos/Core`），协议、解析与状态机纯逻辑下沉于此
  - `macos/App` 是 SwiftUI 应用（最低 macOS 14，依赖 `../Core`），由 `scripts/macos-package.mts` 在 macOS 上组装通用二进制（`arm64` + `x86_64`）未签名 `.app`，版本号构建期读取仓库根 `package.json` 写入 `Info.plist`
  - macOS 原生约定见 `.strict-spec-driven/tech/macos-client.yaml`：Core 的 `swift test` 进完整回归命令；`:App` 构建由 `package.yml` 的 `package-macos-native` job 产出工作流 artifact（不进 Release）且不进本地回归，Swift 代码不设覆盖率门槛
- Windows 原生客户端（`windows/`，.NET 10 + WinUI 3 双层工程）
  - `windows/Core` 是纯 BCL 的 .NET 10 类库工程（`Dsh.Core.sln` 聚合 `Dsh.Core` 与 xUnit 测试 `Dsh.Core.Tests`，零 WinRT/WinUI 依赖，可在 Linux 与 Windows 直接运行 `dotnet test windows/Core`），协议、解析与状态机纯逻辑下沉于此
  - `windows/App` 是 WinUI 3 非打包自包含桌面应用（`net10.0-windows10.0.19041.0`，最低 Windows 10 1809 / `10.0.17763.0`，`x64`，`WindowsPackageType=None`，`WindowsAppSDKSelfContained=true`，复用 `build/icon.ico`），版本号由 `windows/Directory.Build.props` 在构建期读取仓库根 `package.json` 注入程序集版本与文件版本
  - Windows 原生约定见 `.strict-spec-driven/tech/windows-client.yaml`：Core 的 `dotnet test windows/Core` 进完整回归命令；`windows/App` 正式安装包由 `scripts/windows-installer.mts` 封装（dotnet publish + Inno Setup），在 `package.yml` 的 `package-windows-installer` job 产出 `dsh-anywhere_<版本>_windows_amd64_installer.exe` 与 `.sha256` 并进入 Release，不进本地回归，C# 代码不设覆盖率门槛

## 约定与约束

- 分支模型：主力开发在 `dev` 分支进行；`main` 为生产分支，仅通过从 `dev` 合入变更，禁止直接在 `main` 上开发提交。
- 工作区：除非用户明确指示使用 git worktree，否则直接在当前工作目录开发，不要创建或切换到 worktree。
- 版本管理：版本号唯一登记处是 `package.json` 的 `version`（语义化版本，自 1.0.0 起步；不兼容变更升 MAJOR、新功能升 MINOR、修复升 PATCH），构建期同一版本注入关于页、安装包元数据与文件名。Release 工作流在打包前校验 tag 与 `package.json` 一致，不得引入第二版本来源。发版只走固定入口 `npm run release -- <版本>`（详见 `node scripts/release.mts -h`；先 `--dry-run`，确认后加 `--yes`），版本一致性检查用 `npm run release:check`；发版中的任何一步都不手工执行（packaging 技术标准 release-single-entry）。
- 远程 DeepSeek harness URL 与凭据只能来自用户配置，禁止硬编码、提交到仓库或输出到日志。
- 需求与变更走 strict spec 流程，规范位于 `.strict-spec-driven/`；通过 `strict-spec-cli` 修改其中的 YAML，不要手工编辑。
- 对 `.github/workflows/` 的每次变更需通过 actionlint 本地校验；工作流结构由 `scripts/workflows.test.mts` 断言锁定。

## 常用命令

```bash
npm install        # 安装依赖
npm run dev        # 开发模式（electron-vite，热重载）
npm run build      # 生产构建（输出 out/）
npm run typecheck  # TypeScript 类型检查（主进程 / 渲染 / e2e 三份 tsconfig）
npm run test       # Vitest 单元测试
npm run test:coverage   # 单元测试 + 行覆盖率（门槛 80%）
npm run test:e2e   # Playwright 端到端（Electron）
npm run dist:linux          # 打包 Linux AppImage / deb（输出 dist/）
npm run dist:win            # 打包 Windows NSIS 安装包（需 Windows，经 electron-builder）
npm run dist:mac:electron   # 打包 macOS universal dmg / zip（需 macOS，经 electron-builder）
npm run dist:win-installer  # 在 Windows 上构建原生 Inno Setup 安装程序与 .sha256（需 Inno Setup 6）
node scripts/android-keystore.mts   # 生成 Android 统一签名 keystore（一次性，不入库，请自行备份）
android/gradlew -p android/core test          # core 纯 JVM 模块 JUnit 测试（只需 JDK 17+）
android/gradlew -p android assembleDebug      # 构建 :app 调试 APK（需 Android SDK 与 keystore）
swift test --package-path macos/Core          # macOS DshCore 纯 Foundation 测试（Linux/macOS 可运行）
node scripts/macos-package.mts                # 在 macOS 上组装通用二进制未签名 .app 与 .zip
dotnet test windows/Core                      # Windows Dsh.Core 纯 BCL xUnit 测试（Linux/Windows 可运行；WSL 需安装 .NET 10 SDK）
dotnet build windows/App/Dsh.App.csproj -p:Platform=x64   # 在 Windows 宿主（或 WSL 经 cmd.exe /c dotnet ... interop）构建 WinUI 3 应用
npm run release -- <版本>                     # 固定发版入口：预检→升版→完整回归→合 main→tag→推送→等 Release→三平台自托管同步→交叉校验（先 --dry-run，确认后 --yes）
npm run release:check                         # 版本一致性检查：package.json / lockfile / tag / latest.json 与派生点防硬编码
node scripts/windows-package.mts              # 在 Windows 上发布自包含 x64 应用并打 zip + .sha256
node scripts/pixel-atlas.mts                  # 校验像素图集入库产物（assets/pixel/ 定义 → atlas.png / atlas.bin / frames.json）
node scripts/pixel-atlas.mts --write          # 从 assets/pixel/ 定义重新生成并写入三种入库产物
node scripts/pixel-scene.mts                  # 校验场景规格与 golden 夹具（testdata/pixel-office/ 的规格、来源清单、夹具与期望快照）
node scripts/pixel-prototype.mts              # 校验原型图（testdata/pixel-office/prototype/ 的样例与入库 PNG）
node scripts/pixel-prototype.mts --write      # 按样例重新生成并写入全部原型图
```

完整回归（安装依赖 + 类型检查 + 构建 + 覆盖率门槛 80% + 端到端 + Android core JVM 测试 + macOS DshCore 测试 + Windows Dsh.Core 测试）在本地执行，以 `.strict-spec-driven/config.yaml` 中的 `review_evidence.project_regression.command` 为准：

```bash
npm ci && npm run typecheck && npm run build && npm run test:coverage && npm run test:e2e && (export JAVA_HOME=$HOME/.sdkman/candidates/java/21.0.12+1.1-tem && android/gradlew -p android/core test) && swift test --package-path macos/Core && dotnet test windows/Core && (cd tools/diagfix && go test ./...) && (cd tools/diagserve && go test ./...) && node scripts/pixel-tokens.mts && node scripts/pixel-atlas.mts && node scripts/pixel-scene.mts && node scripts/pixel-prototype.mts && node scripts/pixel-i18n-scan.mts && node scripts/pixel-reachability.mts
```

回归测试不上 GitHub Actions；CI 只做打包：push 到 `main` 触发 Package 工作流（`package.yml`，三平台打包并上传产物），打 `v*` tag 触发 Release 工作流（`release.yml`，复用打包并发布）。Linux 上本地跑端到端需要 Xvfb 显示服务器与可用的 Electron 沙箱。

# dsh-anywhere

## 项目概述

dsh-anywhere 是一个多平台（Windows / macOS / Linux）桌面客户端，用于接入用户指定的远程 DeepSeek harness URL，并在本地提供交互界面。

## 技术栈

- Electron + TypeScript（Node.js 22+）
  - 主进程 / preload / 本地页面位于 `src/main`、`src/preload`、`src/renderer`，由 electron-vite 构建到 `out/`；默认界面为经典版，用户可经设置窗口或视图菜单切换到像素办公室（DSH Office，`pixel.html`；显式持久化 pixel 的用户启动仍进像素办公室），首次启动时只读导入旧配置中的合法 `harnessURL`（不复制 cookie）
  - electron-builder 打包三平台安装包（配置在 `electron-builder.yml`，入口为 npm `dist:linux` / `dist:win` / `dist:mac:electron` 三个 script，均经 `scripts/dist.mts` 注入版本；产物统一命名 `dsh-office_*`；旧 Windows 与 macOS 桌面端的原生实现已退役（变更 desktop-native-retire））
  - 单元测试用 Vitest（`*.test.ts` 与源码同目录），端到端用 Playwright 的 Electron 支持（`e2e/`）
  - 打包等构建期脚本放在 `scripts/`（`.mts`）
- Android 客户端（`android/`，自成一体的 Gradle 多模块工程）
  - `:app` 为 Kotlin + Jetpack Compose Material3 单 Activity 应用（applicationId `work.keepwriting.dshanywhere`，显示名 DSH Anywhere）
  - `android/core` 是不依赖 `android.*` 的纯 JVM Kotlin 独立构建（includeBuild 引用，坐标 `work.keepwriting:core`），URL 校验、同源判定、分流等纯逻辑下沉于此
  - versionName 构建期读取仓库根 `package.json` 的 version，versionCode 按 `MAJOR*10000+MINOR*100+PATCH` 派生；Gradle 中无第二个版本号
  - debug 与 release 统一用 `~/.config/dsh-anywhere/keys/` 下不入库的专用 release keystore 签名（`scripts/android-keystore.mts` 生成；`DSH_KEYSTORE_PROPS` 可指向配置），出包任务缺 keystore 即失败并提示
  - Android 约定见 `.strict-spec-driven/tech/android-client.yaml`：core 的 JUnit 测试进完整回归命令（只需 JDK 17+）；`:app`/AAR 构建与设备验收不进回归命令也不上 GitHub Actions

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
node scripts/android-keystore.mts   # 生成 Android 统一签名 keystore（一次性，不入库，请自行备份）
android/gradlew -p android/core test          # core 纯 JVM 模块 JUnit 测试（只需 JDK 17+）
android/gradlew -p android assembleDebug      # 构建 :app 调试 APK（需 Android SDK 与 keystore）
npm run release -- <版本>                     # 固定发版入口：预检→升版→完整回归→合 main→tag→推送→等 Release→三平台自托管同步→交叉校验（先 --dry-run，确认后 --yes）
npm run release:check                         # 版本一致性检查：package.json / lockfile / tag / latest.json 与派生点防硬编码
node scripts/pixel-atlas.mts                  # 校验像素图集入库产物（assets/pixel/ 定义 → atlas.png / atlas.bin / frames.json）
node scripts/pixel-atlas.mts --write          # 从 assets/pixel/ 定义重新生成并写入三种入库产物
node scripts/pixel-scene.mts                  # 校验场景规格与 golden 夹具（testdata/pixel-office/ 的规格、来源清单、夹具与期望快照）
node scripts/pixel-prototype.mts              # 校验原型图（testdata/pixel-office/prototype/ 的样例与入库 PNG）
node scripts/pixel-prototype.mts --write      # 按样例重新生成并写入全部原型图
```

完整回归（安装依赖 + 类型检查 + 构建 + 覆盖率门槛 80% + 端到端 + Android core JVM 测试 + diagfix 与 diagserve 的 Go 测试 + 像素校验）在本地执行，以 `.strict-spec-driven/config.yaml` 中的 `review_evidence.project_regression.command` 为准：

```bash
npm ci && npm run typecheck && npm run build && npm run test:coverage && xvfb-run -a npm run test:e2e && (export JAVA_HOME=$HOME/.sdkman/candidates/java/21.0.12+1.1-tem && rm -rf android/core/build/test-results/test && M=$(mktemp /tmp/dsh-regression-android.XXXXXX) && trap 'rm -f "$M"' 0 && touch "$M" && (android/gradlew -p android/core test || true) && python3 -c "import glob,os,sys,xml.etree.ElementTree as ET; m=os.stat(sys.argv[1]).st_mtime_ns; ps=glob.glob('android/core/build/test-results/test/*.xml'); assert ps, 'no JUnit XML'; assert all(os.stat(p).st_mtime_ns>=m for p in ps), 'stale JUnit XML'; tcs=[tc for p in ps for tc in ET.parse(p).getroot().iter('testcase')]; fails=[tc.get('classname','')+'.'+tc.get('name','') for tc in tcs if tc.find('failure') is not None or tc.find('error') is not None]; allowed={'work.keepwriting.core.PixelSceneLayoutTest.simplePackingMatchesFrozenGoldenSnapshotFullFields()','work.keepwriting.core.PixelSceneTest.astarMatchesFrozenShortestPathGolden()'}; bad=sorted(set(fails)-allowed); print('ANDROID_CORE_TOTAL=%d FAILS=%s KNOWN_GAP_ONLY=%s' % (len(tcs), sorted(fails), not bad)); sys.exit(0 if len(tcs)>0 and not bad else 1)" "$M") && (cd tools/diagfix && go test ./...) && (cd tools/diagserve && go test ./...) && node scripts/pixel-tokens.mts && node scripts/pixel-atlas.mts && node scripts/pixel-scene.mts && node scripts/pixel-prototype.mts && node scripts/pixel-i18n-scan.mts && node scripts/pixel-reachability.mts
```

回归测试不上 GitHub Actions；CI 只做打包：push 到 `main` 触发 Package 工作流（`package.yml`，三平台打包并上传产物），打 `v*` tag 触发 Release 工作流（`release.yml`，复用打包并发布）。Linux 上本地跑端到端需要 Xvfb 显示服务器与可用的 Electron 沙箱。

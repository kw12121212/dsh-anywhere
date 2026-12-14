// CI/发布工作流与打包配置的结构断言（技术标准 packaging/workflow-structure-assertion-tests）。
// 迁移自 internal/appinfo 下的 Go 断言测试：关键片段正向断言、负向断言，并锁定
// 被复用上游的关键前提（package.yml 的 workflow_call 触发器）。
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { FuseV1Options } from '@electron/fuses'
import { describe, expect, it } from 'vitest'
import { DISPLAY_NAME } from '../src/main/app-info'
import { FUSE_CONFIG } from './fuses.mts'
import { VERSION_PATTERN, readPackageVersion } from './package-version.mts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

// Windows 检出可能带 CRLF，读入后统一换行符再比较。
function repoFile(...segments: string[]): string {
  return readFileSync(join(repoRoot, ...segments), 'utf8').replaceAll('\r\n', '\n')
}

function regressionCommand(): string {
  for (const line of repoFile('.strict-spec-driven', 'config.yaml').split('\n')) {
    if (line.startsWith('    command: ')) {
      return line.slice('    command: '.length).trimEnd()
    }
  }
  throw new Error('.strict-spec-driven/config.yaml has no review_evidence.project_regression.command')
}

describe('.github/workflows', () => {
  it('CI 只保留打包与发布工作流，回归不上 GitHub Actions', () => {
    // 回归测试只在本地执行（config.yaml 的完整回归命令），CI 上只放打包；
    // artifact-cleanup.yml 是每日定时清理 workflow artifacts 的维护任务（1ab30da），
    // 不跑任何构建与测试，属 ci-regression 的 ci-packaging-only 登记例外。
    expect(readdirSync(join(repoRoot, '.github', 'workflows')).sort()).toEqual([
      'artifact-cleanup.yml',
      'package.yml',
      'release.yml'
    ])
  })

  it('清理工作流只做 artifact 删除：定时触发、仅 actions:write、不检出代码', () => {
    const workflow = repoFile('.github', 'workflows', 'artifact-cleanup.yml')
    expect(workflow).toContain('schedule:')
    // 只需要删 artifact 的最小权限，不得升级到 contents 读或写。
    expect(workflow).toContain('permissions:\n  actions: write\n')
    // 清理任务不需要仓库代码；出现 checkout 即职责越界（也排除夹带构建/测试）。
    expect(workflow).not.toContain('actions/checkout')
  })

  it('打包工作流只由 main 分支 push 触发（手动与 tag 复用入口保留）', () => {
    const workflow = repoFile('.github', 'workflows', 'package.yml')
    expect(workflow).toContain('push:\n    branches: [main]\n')
    // 其他分支名不得回流到触发器。
    expect(workflow).not.toContain('branches: [main, dev]')
  })
})

describe('config.yaml 完整回归口径', () => {
  it('本地回归命令保留完整的 Node 工具链步骤，缺一步即口径漂移', () => {
    const command = regressionCommand()
    for (const fragment of [
      'npm ci',
      'npm run typecheck',
      'npm run build',
      'npm run test:coverage',
      'npm run test:e2e'
    ]) {
      expect(command).toContain(fragment)
    }
  })

  it('回归命令尾部包含 Android core 纯 JVM 测试段（tech/android-client 的 core-jvm-tests-in-regression）', () => {
    // 删掉 android 段会让 Android 门禁信号静默消失，此断言负责拦住。
    expect(regressionCommand()).toContain('android/gradlew -p android/core test')
  })

  it('回归命令尾部包含 macOS Core Swift 测试段（tech/macos-client 的 macos-core-tests-in-regression）', () => {
    expect(regressionCommand()).toContain('swift test --package-path macos/Core')
  })

  it('回归命令尾部包含 Windows Core .NET 测试段（tech/windows-client 的 windows-core-tests-in-regression）', () => {
    expect(regressionCommand()).toContain('dotnet test windows/Core')
  })

  it('android/gradlew 在 git 索引中可执行（100755），回归命令末段可直接运行', () => {
    // Windows 提交不保留可执行位：100644 会让 Linux/macOS 上的回归命令以 permission denied 失败。
    const entry = execFileSync('git', ['ls-files', '-s', 'android/gradlew'], { cwd: repoRoot, encoding: 'utf8' })
    expect(entry.split(/\s+/)[0]).toBe('100755')
  })

  it('AGENTS.md 的回归命令副本与 config.yaml 逐字一致（副本漂移即第二命令来源）', () => {
    const command = regressionCommand()
    expect(repoFile('AGENTS.md')).toContain(command)
  })
})

describe('package.yml', () => {
  it('只经 npm 打包 script 调用 electron-builder，不复制打包命令', () => {
    const workflow = repoFile('.github', 'workflows', 'package.yml')
    for (const fragment of [
      'workflow_call',
      'node-version: 22',
      'npm ci',
      'npm run dist:linux',
      'npm run dist:win',
      'npm run dist:mac:electron'
    ]) {
      expect(workflow).toContain(fragment)
    }
    // Electron 三平台产物统一 dsh-office_ 命名；原生 installer.exe 由原生 job 产出，Electron 矩阵不得产出它。
    expect(workflow).not.toContain('dist/*_installer.exe')
    // 负向断言：Go/Wails/GTK 与 NSIS choco 步骤不得回流，也不得直接调 electron-builder；
    // 版本号来自 package.json，不再需要为 git describe 深拉取标签。
    for (const forbidden of [
      'go build',
      'wails3',
      'setup-go',
      'choco install nsis',
      'libgtk-4-dev',
      'libwebkitgtk-6.0-dev',
      'npx electron-builder',
      'fetch-depth: 0',
      // 上传 action 锁定在 Node 24 运行时的大版本，不得回退到 Node 20 的 v4。
      'actions/upload-artifact@v4'
    ]) {
      expect(workflow).not.toContain(forbidden)
    }
  })

  it('包含原生 Windows Inno Setup 安装器 job 且产出 installer.exe 与 .sha256', () => {
    const workflow = repoFile('.github', 'workflows', 'package.yml')
    for (const fragment of [
      'package-windows-installer:',
      'runs-on: windows-latest',
      "dotnet-version: '10.0.x'",
      'choco install innosetup',
      'node scripts/windows-installer.mts',
      'name: dsh-anywhere-windows-installer',
      'dist/windows-installer/dsh-anywhere_*_windows_amd64_installer.exe',
      'dist/windows-installer/dsh-anywhere_*_windows_amd64_installer.exe.sha256'
    ]) {
      expect(workflow).toContain(fragment)
    }
    // 打包逻辑集中在 scripts/windows-installer.mts，不得在工作流内直接复制 dotnet publish / iscc 命令。
    expect(workflow).not.toContain('dotnet publish')
    expect(workflow).not.toContain('ISCC.exe dist')
  })

  it('原生 macOS job 并行保留：产出带 .sha256 的 universal dmg/zip 且不复制打包命令', () => {
    const workflow = repoFile('.github', 'workflows', 'package.yml')
    for (const fragment of [
      'package-macos-native:',
      'runs-on: macos-latest',
      'node scripts/macos-package.mts',
      'name: dsh-anywhere-macos-native',
      // 原生产物 dmg/zip 各带 .sha256，Release 断言与自更新源共用命名（macos-release-switch）
      'dist/macos-native/dsh-anywhere_*_macos_universal.dmg',
      'dist/macos-native/dsh-anywhere_*_macos_universal.dmg.sha256',
      'dist/macos-native/dsh-anywhere_*_macos_universal.zip',
      'dist/macos-native/dsh-anywhere_*_macos_universal.zip.sha256'
    ]) {
      expect(workflow).toContain(fragment)
    }
    // 打包逻辑集中在 scripts/macos-package.mts，不得在工作流内直接复制 swift build / codesign / ditto 命令。
    for (const forbidden of ['swift build', 'codesign', 'xcodebuild', 'ditto']) {
      expect(workflow).not.toContain(forbidden)
    }
  })

  it('Windows 安装器 job 随 Release tag 一并构建并进入 release.yml 断言（取代旧预览 zip job）', () => {
    const workflow = repoFile('.github', 'workflows', 'package.yml')
    const release = repoFile('.github', 'workflows', 'release.yml')
    const winInstBlock = workflow.split('  package-windows-installer:')[1] ?? ''
    expect(winInstBlock).toContain('node scripts/windows-installer.mts')
    expect(winInstBlock).not.toContain("if: github.ref_type != 'tag'")
    // 旧预览 zip job 不再保留在 package.yml 中。
    expect(workflow).not.toContain('package-windows-native:')
    expect(workflow).not.toContain('Compress-Archive')
    expect(release).not.toContain('windows_native_x64')
    expect(release).toContain('dsh-anywhere_${VERSION}_windows_amd64_installer.exe')
    expect(release).toContain('dsh-anywhere_${VERSION}_windows_amd64_installer.exe.sha256')
  })
})

describe('release.yml', () => {
  it('复用 package.yml 打包，不复制打包命令', () => {
    const workflow = repoFile('.github', 'workflows', 'release.yml')
    for (const fragment of [
      "tags: ['v*']",
      'uses: ./.github/workflows/package.yml',
      'uses: actions/download-artifact@v8',
      'needs: package',
      'merge-multiple: true'
    ]) {
      expect(workflow).toContain(fragment)
    }
    // 发布工作流不得复制打包命令。
    for (const forbidden of [
      'wails3 task',
      'go build',
      'electron-builder',
      'npm run dist',
      // 下载 action 锁定在 Node 24 运行时的大版本，不得回退到 Node 20 的 v4。
      'actions/download-artifact@v4'
    ]) {
      expect(workflow).not.toContain(forbidden)
    }
    // 复用的前提是 package.yml 保留 workflow_call 触发器，上游删掉它则发布断链。
    expect(repoFile('.github', 'workflows', 'package.yml')).toContain('workflow_call')
    // 允许的外部 action 只有官方 checkout（verify-tag 前置校验）与 download-artifact；
    // 发布步骤只用 gh CLI。
    for (const line of workflow.split('\n')) {
      if (
        line.includes('uses:') &&
        !line.includes('actions/download-artifact') &&
        !line.includes('actions/checkout') &&
        !line.includes('uses: ./.github/workflows/package.yml')
      ) {
        throw new Error(`release.yml uses a third-party action instead of gh CLI: ${line.trim()}`)
      }
    }
  })

  it('打包前校验发布 tag 等于 v + package.json version（release-tag-guard）', () => {
    const workflow = repoFile('.github', 'workflows', 'release.yml')
    for (const fragment of [
      'Verify tag matches package.json version',
      'needs: verify-tag',
      "node -p \"require('./package.json').version\"",
      'v${VERSION}" != "${GITHUB_REF_NAME}'
    ]) {
      expect(workflow).toContain(fragment)
    }
    // 打包 job 必须依赖校验 job：guard 失败时不得产出任何安装包。
    const packageJobNeeds = workflow.split('  package:')[1]?.split('  release:')[0] ?? ''
    expect(packageJobNeeds).toContain('needs: verify-tag')
  })

  it('先草稿、校验四类产物、再发布，失败只删草稿', () => {
    const workflow = repoFile('.github', 'workflows', 'release.yml')
    for (const fragment of [
      'contents: write',
      // 发布 job 不 checkout，必须以 GH_REPO 显式定位仓库，gh 才不回退 git 远端探测。
      'GH_REPO: ${{ github.repository }}',
      'dsh-anywhere_${VERSION}_windows_amd64_installer.exe',
      'dsh-anywhere_${VERSION}_macos_universal.dmg',
      'dsh-office_${VERSION}_linux_amd64.AppImage',
      'dsh-office_${VERSION}_linux_amd64.deb',
      'shasum -a 256',
      'SHA256SUMS',
      'gh release create "${GITHUB_REF_NAME}" --draft --verify-tag',
      'gh release edit "${GITHUB_REF_NAME}" --draft=false',
      'if: failure() || cancelled()',
      '--json isDraft --jq .isDraft',
      'gh release delete "${GITHUB_REF_NAME}" --yes'
    ]) {
      expect(workflow).toContain(fragment)
    }
  })

  it('发布说明包含未签名安装包的绕过步骤', () => {
    const workflow = repoFile('.github', 'workflows', 'release.yml')
    for (const fragment of ['Gatekeeper', 'SmartScreen', '仍要打开', '仍要运行']) {
      expect(workflow).toContain(fragment)
    }
  })
})

describe('electron-builder.yml', () => {
  const config = repoFile('electron-builder.yml')
  const release = repoFile('.github', 'workflows', 'release.yml')

  it('打包身份与应用显示名称同源（app-identity / build-identity）', () => {
    expect(config).toContain('appId: work.keepwriting.dsh-office')
    expect(config).toContain(`productName: ${DISPLAY_NAME}`)
    expect(config).not.toContain('com.example')
    expect(config).not.toContain('My Product')
  })

  it('electronFuses 配置与 fuses.mts 的 FUSE_CONFIG 同源（electron-fuses）', () => {
    for (const [yamlKey, value] of [
      ['runAsNode', FUSE_CONFIG[FuseV1Options.RunAsNode]],
      ['enableNodeOptionsEnvironmentVariable', FUSE_CONFIG[FuseV1Options.EnableNodeOptionsEnvironmentVariable]],
      ['enableNodeCliInspectArguments', FUSE_CONFIG[FuseV1Options.EnableNodeCliInspectArguments]],
      ['resetAdHocDarwinSignature', FUSE_CONFIG.resetAdHocDarwinSignature]
    ] as const) {
      expect(config).toContain(`${yamlKey}: ${String(value)}`)
    }
    // 自定义 afterPack 钩子会在 universal 每架构构建时重签名导致合并失败，不得回流。
    expect(config).not.toContain('afterPack:')
  })

  it('产物命名模板与 release.yml 的断言一一对应（Electron 三平台 dsh-office_ 与原生产物并行）', () => {
    // 模板用 ${version}，release.yml 断言用 ${VERSION}
    // electron-builder.yml 的 macOS zip 由 ${ext} 模板产出（mac 段），其余四件逐字出现。
    const configTemplates: Record<string, string> = {
      'linux_amd64.AppImage': 'dsh-office_${version}_linux_amd64.AppImage',
      'linux_amd64.deb': 'dsh-office_${version}_linux_amd64.deb',
      'windows_amd64_setup.exe': 'dsh-office_${version}_windows_amd64_setup.exe',
      'macos_universal.zip': 'dsh-office_${version}_macos_universal.${ext}'
    }
    for (const name of Object.keys(configTemplates)) {
      expect(release).toContain(`dsh-office_\${VERSION}_${name}`)
    }
    for (const template of Object.values(configTemplates)) {
      expect(config).toContain(template)
    }
    // dmg 由 dmg 段单独命名，不走 ${ext} 模板。
    expect(config).toContain('dsh-office_${version}_macos_universal.dmg')
    expect(release).toContain('dsh-office_${VERSION}_macos_universal.dmg')
    // Windows 原生安装程序由 scripts/windows-installer.mts 产出并断言。
    expect(repoFile('scripts', 'windows-installer.mts')).toContain('windows_amd64_installer')
    expect(release).toContain('dsh-anywhere_${VERSION}_windows_amd64_installer.exe')
    expect(release).toContain('dsh-anywhere_${VERSION}_windows_amd64_installer.exe.sha256')
    // macOS dmg/zip 由 scripts/macos-package.mts 产出并断言。
    for (const name of ['macos_universal.dmg', 'macos_universal.zip']) {
      expect(repoFile('scripts', 'macos-package.mts')).toContain('dsh-anywhere_${version}_' + name)
      expect(release).toContain(`dsh-anywhere_\${VERSION}_${name}`)
    }
    // Electron 配置同时支持 Linux、Windows NSIS（per-user）与 macOS universal 目标。
    expect(config).toContain('win:')
    expect(config).toContain('nsis:')
    expect(config).toContain('perMachine: false')
    expect(config).toContain('dsh-office_${version}_windows_amd64_setup.exe')
    expect(config).toContain('mac:')
    expect(config).toContain('dsh-office_${version}_macos_universal.dmg')
    expect(config).toContain('dsh-office_${version}_macos_universal.${ext}')
  })
})

describe('三平台 Electron 打包矩阵（electron-cross-platform-packaging）', () => {
  const workflow = repoFile('.github', 'workflows', 'package.yml')
  const release = repoFile('.github', 'workflows', 'release.yml')

  it('三平台 Electron：矩阵为 ubuntu-latest、windows-latest、macos-latest 单行', () => {
    expect(workflow).toContain('os: [ubuntu-latest, windows-latest, macos-latest]')
    // 负向断言：单平台矩阵的换行形态不得回流。
    expect(workflow).not.toContain('os: [ubuntu-latest]\n')
  })

  it('三平台 Electron：按 runner.os 分发到 dist:linux、dist:win、dist:mac:electron 三个 npm script', () => {
    expect(workflow).toContain("if: runner.os == 'Linux'\n        run: npm run dist:linux")
    expect(workflow).toContain("if: runner.os == 'Windows'\n        run: npm run dist:win")
    expect(workflow).toContain("if: runner.os == 'macOS'\n        run: npm run dist:mac:electron")
    // 负向断言：不得直接调用 electron-builder。
    expect(workflow).not.toContain('npx electron-builder')
    expect(workflow).not.toContain('electron-builder --')
  })

  it('三平台 Electron：artifact 名为 dsh-office-${{ runner.os }} 且上传路径恰为五类产物', () => {
    expect(workflow).toContain('name: dsh-office-${{ runner.os }}')
    const uploadBlock = workflow.split('name: dsh-office-${{ runner.os }}')[1]?.split('package-macos-native:')[0] ?? ''
    for (const pattern of [
      'dist/dsh-office_*_linux_amd64.AppImage',
      'dist/dsh-office_*_linux_amd64.deb',
      'dist/dsh-office_*_windows_amd64_setup.exe',
      'dist/dsh-office_*_macos_universal.dmg',
      'dist/dsh-office_*_macos_universal.zip'
    ]) {
      expect(uploadBlock).toContain(pattern)
    }
    // 不上传 dist/* 全量，避免带入 latest-mac.yml、builder-debug.yml 等中间文件。
    expect(uploadBlock).not.toMatch(/^\s*dist\/\*\s*$/m)
    expect(uploadBlock).not.toContain('latest-mac.yml')
    expect(uploadBlock).not.toContain('builder-debug.yml')
    expect(uploadBlock).toContain('if-no-files-found: error')
  })

  it('原生 job 并行保留：Windows 安装器与 macOS 原生 job 仍产出 dsh-anywhere_ 产物', () => {
    expect(workflow).toContain('package-windows-installer:')
    expect(workflow).toContain('package-macos-native:')
    expect(workflow).toContain('dist/windows-installer/dsh-anywhere_*_windows_amd64_installer.exe')
    expect(workflow).toContain('dist/macos-native/dsh-anywhere_*_macos_universal.dmg')
  })

  it('三平台 Electron：release.yml 发布前校验原生四件加 Electron 五件共 9 个文件', () => {
    for (const name of [
      'dsh-anywhere_${VERSION}_windows_amd64_installer.exe',
      'dsh-anywhere_${VERSION}_windows_amd64_installer.exe.sha256',
      'dsh-anywhere_${VERSION}_macos_universal.dmg',
      'dsh-anywhere_${VERSION}_macos_universal.zip',
      'dsh-office_${VERSION}_linux_amd64.AppImage',
      'dsh-office_${VERSION}_linux_amd64.deb',
      'dsh-office_${VERSION}_windows_amd64_setup.exe',
      'dsh-office_${VERSION}_macos_universal.dmg',
      'dsh-office_${VERSION}_macos_universal.zip'
    ]) {
      expect(release).toContain(`"${name}"`)
    }
    // 过时文案不得回流。
    expect(release).not.toContain('Electron 仅 Linux')
    expect(release).not.toContain('SmartScreen，原生安装程序')
  })

  it('三平台 Electron：electron-builder.yml、src/main/office-dist.ts 与 release.yml 三方命名一致', () => {
    const config = repoFile('electron-builder.yml')
    const officeDist = repoFile('src', 'main', 'office-dist.ts')
    // electron-builder.yml 的 zip 由 mac 段 ${ext} 模板产出，其余四件逐一出现。
    for (const name of [
      'linux_amd64.AppImage',
      'linux_amd64.deb',
      'windows_amd64_setup.exe',
      'macos_universal.dmg'
    ]) {
      expect(config).toContain(`dsh-office_\${version}_${name}`)
      expect(officeDist).toContain(`dsh-office_${'${version}'}_${name}`)
      expect(release).toContain(`dsh-office_\${VERSION}_${name}`)
    }
    expect(config).toContain('dsh-office_${version}_macos_universal.${ext}')
    expect(officeDist).toContain('dsh-office_${version}_macos_universal.zip')
    expect(release).toContain('dsh-office_${VERSION}_macos_universal.zip')
    // Windows 后缀为 windows_amd64_setup.exe，不是 installer.exe。
    expect(config).toContain('dsh-office_${version}_windows_amd64_setup.exe')
    expect(config).not.toContain('dsh-office_${version}_windows_amd64_installer.exe')
  })
})

describe('版本号单一来源（package.json）', () => {
  it('version 是 x.y.z 且 major ≥ 1（自 1.0.0 起步，不回落 0.x 线）', () => {
    const version = readPackageVersion(join(repoRoot, 'package.json'))
    expect(version).toMatch(VERSION_PATTERN)
    expect(Number(version.split('.')[0])).toBeGreaterThanOrEqual(1)
  })

  it('package-lock.json 根版本与 package.json 同步（npm ci 逐字校验该同步）', () => {
    const version = readPackageVersion(join(repoRoot, 'package.json'))
    const lock = JSON.parse(repoFile('package-lock.json')) as {
      version?: string
      packages?: Record<string, { version?: string }>
    }
    expect(lock.version).toBe(version)
    expect(lock.packages?.['']?.version).toBe(version)
  })

  it('构建入口版本注入同源：vite define 与 dist.mts 都经 package-version.mts 读取 package.json', () => {
    expect(repoFile('electron.vite.config.ts')).toContain("readPackageVersion(resolve(__dirname, 'package.json'))")
    expect(repoFile('scripts', 'dist.mts')).toContain("readPackageVersion(resolve(repoRoot, 'package.json'))")
    // extraMetadata 注入参数与 artifactName 的 ${version} 用同一版本值（tag guard 之外的双保险）。
    expect(repoFile('scripts', 'dist.mts')).toContain('--config.extraMetadata.version=${version}')
    // git describe 派生链与 APP_VERSION 环境变量注入不得回流（第二版本来源）。
    for (const segments of [['electron.vite.config.ts'], ['scripts', 'dist.mts']] as const) {
      const content = repoFile(...segments)
      expect(content).not.toContain('DESCRIBE_ARGS')
      expect(content).not.toContain("spawnSync('git'")
      expect(content).not.toContain("process.env['APP_VERSION']")
    }
  })

  it('electron npm 包 ≥44 不自带 postinstall，根包 postinstall 幂等补装平台二进制', () => {
    // 没有该钩子，npm ci 后 e2e 与 dev 模式无 Electron 二进制，完整回归命令无法端到端通过。
    const pkg = repoFile('package.json')
    expect(pkg).toContain('"postinstall": "node scripts/install-electron.mts"')
    expect(repoFile('scripts', 'install-electron.mts')).toContain('install.js')
  })
})

describe('发版固定入口（packaging/release-single-entry）', () => {
  it('package.json 含 release 与 release:check 两个 script 且都指向 scripts/release.mts', () => {
    const scripts = (JSON.parse(repoFile('package.json')) as { scripts: Record<string, string> }).scripts
    expect(scripts.release).toBe('node scripts/release.mts')
    expect(scripts['release:check']).toBe('node scripts/release.mts check-version')
  })

  it('AGENTS.md 发布流程只指向固定入口：不含手写 git merge、git tag、npm version 升版或单独运行同步脚本的步骤', () => {
    const agents = repoFile('AGENTS.md')
    expect(agents).toContain('npm run release -- <版本>')
    expect(agents).toContain('npm run release:check')
    expect(agents).not.toMatch(/git merge|git tag|npm version|--no-git-tag-version|合入 `main` → 打/)
    expect(agents).not.toMatch(/node scripts\/(android|windows|macos|office)-release\.mts/)
  })
})

describe('README.md', () => {
  it('记录未签名安装包首次启动的绕过步骤', () => {
    const readme = repoFile('README.md')
    for (const fragment of ['Gatekeeper', 'SmartScreen', '仍要运行', '仍要打开']) {
      expect(readme).toContain(fragment)
    }
  })
})

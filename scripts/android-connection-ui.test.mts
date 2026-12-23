// Android 连接状态 UI 紧凑化结构断言（android-connection-status-compact）：
// Android :app 没有 Compose 单测环境，本测试在完整回归里锁定端侧结构契约（同 workflows.test.mts /
// dsbot-baseline-consistency.test.mts 的做法；行为由 API 31 模拟器截图与交互证据验证）：
// - 移除占屏的离线提示条，连接状态收进顶栏状态胶囊（点按重试、长按详情、重试中显示正在连接、排队条数徽标）；
// - 新建连接详情对话框承载连接状态/干净地址/离线原因/修改地址与版本不一致说明（本次不再提示）；
// - 版本提示条不再占整行，改为受 versionBanner/versionBannerDismissed 门控的紧凑提示标记；
// - 三个溢出菜单（经典壳、私聊、群聊）都含「连接详情」入口；中英文字符串齐备。
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const appDir = join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere')
const read = (name: string): string => readFileSync(join(appDir, name), 'utf8').replaceAll('\r\n', '\n')
const exists = (name: string): boolean => existsSync(join(appDir, name))
const resRead = (locale: string): string =>
  readFileSync(join(repoRoot, 'android/app/src/main/res', locale, 'strings.xml'), 'utf8').replaceAll('\r\n', '\n')

/** 切出顶层函数的函数体（Kotlin 文件里顶层函数的结尾花括号在行首）。 */
function fnBody(src: string, signature: string): string {
  const start = src.indexOf(signature)
  expect(start, `missing ${signature}`).toBeGreaterThanOrEqual(0)
  const end = src.indexOf('\n}\n', start)
  expect(end, `unterminated ${signature}`).toBeGreaterThan(start)
  return src.slice(start, end + 2)
}

/** 切出调用块的参数部分（从 `name(` 到独占一行的收尾 `)`）。 */
function callArgs(src: string, name: string): string {
  const re = new RegExp(name.replace('(', '\\(') + '([\\s\\S]{0,1200}?)\\n\\s*\\)')
  const m = re.exec(src)
  expect(m, `missing call ${name}`).toBeTruthy()
  return m === null ? '' : m[1]
}

describe('Android 连接状态 UI 紧凑化（android-connection-status-compact）', () => {
  it('占屏的离线提示条已移除且无残留引用', () => {
    expect(exists('OfflineNoticeBar.kt')).toBe(false)
    expect(read('NativeShell.kt')).not.toContain('OfflineNoticeBar')
    expect(read('ShellTopBar.kt')).not.toContain('OfflineNoticeBar')
  })

  it('顶栏状态胶囊点按即重试、长按打开详情、重试中显示正在连接、带排队徽标与 48dp 触控区', () => {
    const src = read('ShellTopBar.kt')
    const body = fnBody(src, 'private fun StatusPill(')
    expect(body).toContain('combinedClickable')
    expect(body).toContain('minimumInteractiveComponentSize')
    expect(body).toContain('status_pill_retry_desc')
    expect(body).toContain('main_connecting')
    expect(body).toContain('refreshing')
    expect(body).toContain('queued')
    expect(body).toContain('onLongClick')
    // 调用点把 connection.retry() 与 onOpenConnectionDetails 接进胶囊（切掉函数定义再切调用块，避免命中定义）
    const call = callArgs(src.replace('private fun StatusPill(', ''), 'StatusPill(')
    expect(call).toContain('connection.retry()')
    expect(call).toContain('onOpenConnectionDetails')
    expect(call).toContain('connection.queuedSends')
    // 三个溢出菜单（经典壳、私聊、群聊）都有「连接详情」入口
    for (const name of ['private fun OverflowMenu(', 'private fun BotChatOverflowMenu(', 'private fun RoomChatOverflowMenu(']) {
      const menu = fnBody(src, name)
      expect(menu, name).toContain('tr("连接详情", "Connection details")')
      expect(menu, name).toContain('onOpenConnectionDetails')
    }
  })

  it('顶栏与像素壳有受 versionBanner 门控的紧凑版本不一致提示标记，不再渲染整行版本提示条', () => {
    const top = read('ShellTopBar.kt')
    const shell = read('NativeShell.kt')
    const pixel = read('PixelOfficeScreen.kt')
    expect(top).toContain('version_mismatch_marker_desc')
    expect(top).toContain('versionBanner')
    expect(top).toContain('versionBannerDismissed')
    expect(pixel).toContain('version_mismatch_marker_desc')
    expect(pixel).toContain('versionBanner')
    expect(pixel).toContain('versionBannerDismissed')
    expect(pixel).toContain('onOpenConnectionDetails')
    expect(shell).not.toContain('version_banner_mismatch')
    expect(pixel).not.toContain('version_banner_mismatch')
  })

  it('连接详情对话框存在并承载连接状态、干净地址、离线原因、排队条数与版本说明', () => {
    expect(exists('ConnectionDetailsDialog.kt')).toBe(true)
    const dialog = read('ConnectionDetailsDialog.kt')
    for (const token of [
      'AlertDialog',
      'offlineNotice',
      'cleanUrlText',
      'queuedSends',
      'version_banner_mismatch',
      'version_banner_dismiss',
      'error_change_address',
      'error_retry',
      'error_hint_',
    ]) {
      expect(dialog, token).toContain(token)
    }
    const shell = read('NativeShell.kt')
    expect(shell).toContain('ConnectionDetailsDialog(')
    // 两处外壳调用块都接上连接详情入口
    expect(callArgs(shell, 'ShellTopBar(')).toContain('onOpenConnectionDetails')
    expect(callArgs(shell, 'PixelOfficeScreen(')).toContain('onOpenConnectionDetails')
    expect(shell).not.toContain('OfflineNoticeBar(')
  })

  it('状态胶囊点按后本地至少约 0.8 秒显示正在连接（与 refreshing 取或，无网络瞬间失败也有可见反馈）', () => {
    const src = read('ShellTopBar.kt')
    expect(src).toContain('private const val STATUS_PILL_MIN_CONNECTING_MS = 800L')
    const body = fnBody(src, 'private fun StatusPill(')
    expect(body).toContain('LaunchedEffect')
    expect(body).toContain('delay(STATUS_PILL_MIN_CONNECTING_MS)')
    expect(body).toContain('refreshing || retryFeedback')
    expect(body).toContain('retryFeedback = true')
    expect(body).toContain('onRetry()')
  })

  it('新增中英文字符串齐备', () => {
    const keys = [
      'connection_details_title',
      'connection_details_open',
      'connection_details_address',
      'connection_details_status',
      'version_mismatch_marker_desc',
      'status_pill_retry_desc',
    ]
    for (const locale of ['values', 'values-en']) {
      const xml = resRead(locale)
      for (const key of keys) expect(xml, `${locale}:${key}`).toContain(`name="${key}"`)
    }
  })
})

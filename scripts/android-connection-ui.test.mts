// Android 连接状态 UI 紧凑化结构断言（android-connection-status-compact）：
// Android :app 没有 Compose 单测环境，本测试在完整回归里锁定端侧结构契约（同 workflows.test.mts /
// dsbot-baseline-consistency.test.mts 的做法；行为由 API 31 模拟器截图与交互证据验证）：
// - 移除占屏的离线提示条，连接状态收进顶栏状态胶囊（点按重试、长按详情、排队条数徽标）；
// - 连接详情对话框承载离线原因/干净地址/修改地址与版本不一致说明（本次不再提示）；
// - 版本提示条不再占整行，改为顶栏紧凑提示标记；经典壳与像素壳统一接入；中英文字符串齐备。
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

describe('Android 连接状态 UI 紧凑化（android-connection-status-compact）', () => {
  it('占屏的离线提示条已移除且无残留引用', () => {
    expect(exists('OfflineNoticeBar.kt')).toBe(false)
    expect(read('NativeShell.kt')).not.toContain('OfflineNoticeBar')
    expect(read('ShellTopBar.kt')).not.toContain('OfflineNoticeBar')
  })

  it('顶栏状态胶囊点按即重试、长按打开详情、带排队徽标与 48dp 触控区', () => {
    const src = read('ShellTopBar.kt')
    expect(src).toContain('connection.retry()')
    expect(src).toContain('combinedClickable')
    expect(src).toContain('minimumInteractiveComponentSize')
    expect(src).toContain('onOpenConnectionDetails')
    expect(src).toContain('queuedSends')
    expect(src).toContain('status_pill_retry_desc')
    expect(src).toContain('connection_details_open')
  })

  it('顶栏有紧凑版本不一致提示标记，不再渲染整行版本提示条', () => {
    const top = read('ShellTopBar.kt')
    const shell = read('NativeShell.kt')
    const pixel = read('PixelOfficeScreen.kt')
    expect(top).toContain('version_mismatch_marker_desc')
    expect(pixel).toContain('version_mismatch_marker_desc')
    expect(pixel).toContain('onOpenConnectionDetails')
    expect(shell).not.toContain('version_banner_mismatch')
    expect(pixel).not.toContain('version_banner_mismatch')
  })

  it('连接详情对话框存在并承载离线原因、干净地址、排队条数与版本说明', () => {
    expect(exists('ConnectionDetailsDialog.kt')).toBe(true)
    const dialog = read('ConnectionDetailsDialog.kt')
    for (const token of [
      'AlertDialog',
      'offlineNotice',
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
    expect(shell).toContain('onOpenConnectionDetails')
    expect(shell).not.toContain('OfflineNoticeBar(')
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

import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildIsolatedUpdateFetchInit,
  compareSemver,
  pickOfficeUpdate,
  resolveOfficeInstallAction,
  validateUpdateSourceUrl,
  verifyDownloadedFileSha256
} from './office-update'

const dirs: string[] = []
function makeDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'dsh-office-upd-'))
  dirs.push(d)
  return d
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

describe('office-update（DSH Office 自更新）', () => {
  it('更新源仅接受无内嵌凭据的 https 地址', () => {
    expect(validateUpdateSourceUrl('not-a-url')).toEqual({ ok: false, reason: 'invalid' })
    expect(validateUpdateSourceUrl('http://updates.example.com')).toEqual({
      ok: false,
      reason: 'https-only'
    })
    expect(validateUpdateSourceUrl('https://user:pass@updates.example.com')).toEqual({
      ok: false,
      reason: 'has-credentials'
    })
    expect(validateUpdateSourceUrl('https://updates.example.com/dsh/')).toEqual({
      ok: true,
      url: 'https://updates.example.com/dsh'
    })
  })

  it('按平台键匹配 DSH Office 条目并校验文件名、sha256 与版本大小', () => {
    const validSha = 'a'.repeat(64)
    expect(compareSemver('1.18.0', '1.17.0')).toBe(1)
    expect(compareSemver('1.17.0', '1.17.0')).toBe(0)
    expect(compareSemver('1.16.9', '1.17.0')).toBe(-1)

    expect(pickOfficeUpdate({}, 'office-linux', '1.17.0')).toEqual({
      status: 'invalid',
      reason: 'missing-entry'
    })
    expect(
      pickOfficeUpdate(
        { 'office-linux': { version: 'bad', file: 'dsh-office_1.18.0_linux_amd64.AppImage', sha256: validSha } },
        'office-linux',
        '1.17.0'
      )
    ).toEqual({ status: 'invalid', reason: 'bad-version' })
    expect(
      pickOfficeUpdate(
        { 'office-linux': { version: '1.18.0', file: 'dsh-anywhere_1.18.0_linux_amd64.AppImage', sha256: validSha } },
        'office-linux',
        '1.17.0'
      )
    ).toEqual({ status: 'invalid', reason: 'bad-filename' })
    expect(
      pickOfficeUpdate(
        { 'office-linux': { version: '1.18.0', file: 'dsh-office_1.18.0_linux_amd64.AppImage', sha256: 'short' } },
        'office-linux',
        '1.17.0'
      )
    ).toEqual({ status: 'invalid', reason: 'bad-sha256' })
    expect(
      pickOfficeUpdate(
        { 'office-linux': { version: '1.17.0', file: 'dsh-office_1.17.0_linux_amd64.AppImage', sha256: validSha } },
        'office-linux',
        '1.17.0'
      )
    ).toEqual({ status: 'up-to-date' })

    const avail = pickOfficeUpdate(
      {
        'office-windows': {
          version: '1.18.0',
          file: 'dsh-office_1.18.0_windows_amd64_setup.exe',
          sha256: validSha,
          size: 1024
        }
      },
      'office-windows',
      '1.17.0'
    )
    expect(avail.status).toBe('available')
  })

  it('更新请求与 harness 会话隔离，不携带 cookie 或认证头', () => {
    const init = buildIsolatedUpdateFetchInit()
    expect(init.credentials).toBe('omit')
    const headers = init.headers as Record<string, string>
    expect(headers.Cookie).toBeUndefined()
    expect(headers.Authorization).toBeUndefined()
  })

  it('sha256 校验通过保留文件，不符时立即删除临时文件', async () => {
    const dir = makeDir()
    const payload = Buffer.from('office-binary-payload')
    const goodSha = createHash('sha256').update(payload).digest('hex')

    const goodFile = join(dir, 'good.bin')
    writeFileSync(goodFile, payload)
    expect(await verifyDownloadedFileSha256(goodFile, goodSha)).toEqual({ ok: true, actual: goodSha })
    expect(existsSync(goodFile)).toBe(true)

    const badFile = join(dir, 'bad.bin')
    writeFileSync(badFile, payload)
    const badRes = await verifyDownloadedFileSha256(badFile, '0'.repeat(64))
    expect(badRes).toEqual({ ok: false, actual: goodSha, deleted: true })
    expect(existsSync(badFile)).toBe(false)
  })

  it('按平台与包类型映射安装动作（deb 打开目录不申请 root）', () => {
    expect(resolveOfficeInstallAction('win32', 'dsh-office_1.18.0_windows_amd64_setup.exe')).toEqual({
      kind: 'win-silent-with-fallback'
    })
    expect(resolveOfficeInstallAction('darwin', 'dsh-office_1.18.0_macos_universal.zip')).toEqual({
      kind: 'macos-replace'
    })
    expect(resolveOfficeInstallAction('linux', 'dsh-office_1.18.0_linux_amd64.AppImage')).toEqual({
      kind: 'linux-appimage-replace'
    })
    expect(resolveOfficeInstallAction('linux', 'dsh-office_1.18.0_linux_amd64.deb')).toEqual({
      kind: 'linux-deb-open-dir'
    })
  })
})

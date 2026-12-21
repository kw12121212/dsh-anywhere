import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  OFFICE_UPDATE_MAX_ATTEMPTS,
  OFFICE_UPDATE_MAX_BYTES,
  buildIsolatedUpdateFetchInit,
  classifyHttpStatus,
  compareSemver,
  decideResume,
  isTransientUpdateCode,
  parseContentRange,
  pickOfficeUpdate,
  resolveOfficeInstallAction,
  strongEtag,
  updateRetryDelayMs,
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

  it('临时失败分类与退避：408→timeout、429→http-429、5xx→http-5xx、其余 4xx→http-4xx；只有 network/timeout/http-5xx/http-429 重试；退避 1s/2s/4s/8s/16s 封顶 30s、最多 5 次', () => {
    expect(OFFICE_UPDATE_MAX_ATTEMPTS).toBe(5)
    expect(classifyHttpStatus(408)).toBe('timeout')
    expect(classifyHttpStatus(429)).toBe('http-429')
    for (const status of [500, 503, 599]) expect(classifyHttpStatus(status)).toBe('http-5xx')
    for (const status of [400, 401, 403, 404, 409, 413, 422]) expect(classifyHttpStatus(status)).toBe('http-4xx')
    for (const code of ['network', 'timeout', 'http-5xx', 'http-429']) expect(isTransientUpdateCode(code)).toBe(true)
    for (const code of ['http-4xx', 'sha256-mismatch', 'no-source', 'busy', 'redirect-blocked', 'size-exceeded', 'invalid-manifest']) {
      expect(isTransientUpdateCode(code)).toBe(false)
    }
    expect([1, 2, 3, 4, 5].map((n) => updateRetryDelayMs(n))).toEqual([1000, 2000, 4000, 8000, 16000])
    expect(updateRetryDelayMs(6)).toBe(30000)
    expect(updateRetryDelayMs(0)).toBe(1000)
    expect(OFFICE_UPDATE_MAX_BYTES).toBe(256 * 1024 * 1024)
  })

  it('Content-Range 解析与续传决策：206 正常追加、起点不符 / 总长不符 / 校验器变化 / 200 从头重下；416 已完整交校验、不完整从头；bytes */total 与弱 ETag', () => {
    expect(parseContentRange('bytes 100-199/1000')).toEqual({ kind: 'range', start: 100, end: 199, total: 1000 })
    expect(parseContentRange('bytes 0-0/*')).toEqual({ kind: 'range', start: 0, end: 0, total: null })
    expect(parseContentRange('bytes */1000')).toEqual({ kind: 'unsatisfied', total: 1000 })
    expect(parseContentRange('bytes */*')).toEqual({ kind: 'unsatisfied', total: null })
    for (const bad of ['', 'items 0-1/2', 'bytes 5-4/10', 'bytes 10-20/10', 'bytes a-b/c', 'bytes 1-2', null, undefined]) {
      expect(parseContentRange(bad as string | null | undefined)).toBeNull()
    }
    // 强 ETag 才算校验器；弱 ETag W/ 开头视为没有
    expect(strongEtag('"abc"')).toBe('"abc"')
    expect(strongEtag('W/"abc"')).toBeNull()
    expect(strongEtag(null)).toBeNull()
    const held = { etag: '"v1"', lastModified: 'Tue, 21 Dec 2026 00:00:00 GMT' }
    const same = { etag: '"v1"', lastModified: 'Tue, 21 Dec 2026 00:00:00 GMT' }
    const base = { contentRange: parseContentRange('bytes 500-999/1000'), existingBytes: 500, expectedSize: 1000, held, received: same }
    expect(decideResume({ ...base, status: 206 })).toBe('append')
    expect(decideResume({ ...base, status: 206, contentRange: parseContentRange('bytes 499-999/1000') })).toBe('restart') // 起点不符
    expect(decideResume({ ...base, status: 206, contentRange: parseContentRange('bytes 500-999/2000') })).toBe('restart') // 总长与 expectedSize 不符
    expect(decideResume({ ...base, status: 206, contentRange: parseContentRange('bytes 500-999/*') })).toBe('restart') // 总长未知不能追加
    expect(decideResume({ ...base, status: 206, received: { etag: '"v2"', lastModified: same.lastModified } })).toBe('restart') // 校验器变化
    expect(decideResume({ ...base, status: 206, received: { etag: 'W/"v1"', lastModified: same.lastModified } })).toBe('restart') // 响应只剩弱 ETag
    expect(
      decideResume({ ...base, status: 206, held: { etag: 'W/"v1"', lastModified: same.lastModified }, received: { etag: 'W/"v1"', lastModified: same.lastModified } })
    ).toBe('append') // 没有强 ETag 时按同一 Last-Modified 判未变
    expect(decideResume({ ...base, status: 206, held: { etag: 'W/"v1"', lastModified: null }, received: { etag: null, lastModified: null } })).toBe('restart') // 无法证明未变
    expect(decideResume({ ...base, status: 206, existingBytes: 0 })).toBe('restart') // 没有可续传的部分
    expect(decideResume({ ...base, status: 200 })).toBe('restart') // 服务端忽略 Range
    expect(decideResume({ ...base, status: 416, contentRange: parseContentRange('bytes */1000'), existingBytes: 1000 })).toBe('complete') // 416 已完整
    expect(decideResume({ ...base, status: 416, contentRange: parseContentRange('bytes */*'), existingBytes: 1000 })).toBe('complete') // total 未知但等于 expectedSize
    expect(decideResume({ ...base, status: 416, contentRange: parseContentRange('bytes */1000'), existingBytes: 400 })).toBe('restart') // 416 不完整
    expect(decideResume({ ...base, status: 416, contentRange: null, existingBytes: 1000 })).toBe('restart') // 非法 Content-Range
  })

  it('416 total 不符时从头重下：服务端在 416 里给出了 total，已下载字节与它不等就不能判完整（哪怕碰巧等于候选给的 expectedSize）；只有 bytes */* 才回退 expectedSize', () => {
    const held = { etag: '"v1"', lastModified: null }
    const mismatch = { status: 416, contentRange: parseContentRange('bytes */1000'), held, received: held }
    // 已下载 400 字节、候选也说 400：服务端给的 total 才是权威，与已下载字节不等 → 从头重下
    expect(decideResume({ ...mismatch, existingBytes: 400, expectedSize: 400 })).toBe('restart')
    expect(decideResume({ ...mismatch, existingBytes: 400, expectedSize: null })).toBe('restart')
    // 与 total 相等才算完整
    expect(decideResume({ ...mismatch, existingBytes: 1000, expectedSize: 400 })).toBe('complete')
    // 只有 bytes */*（total 未知）才回退 expectedSize
    expect(decideResume({ ...mismatch, contentRange: parseContentRange('bytes */*'), existingBytes: 400, expectedSize: 400 })).toBe('complete')
  })
})

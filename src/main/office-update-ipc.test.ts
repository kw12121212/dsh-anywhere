import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import {
  OFFICE_UPDATE_AUTO_CHECK_INTERVAL_MS,
  OFFICE_UPDATE_MAX_BYTES,
  OfficeUpdateService,
  createDefaultInstallExecutor,
  isAllowedPixelSender,
  type OfficeHttpRequest,
  type OfficeInstallExecutor,
  type OfficeInstallFs,
  type OfficeUpdateServiceDeps
} from './office-update-ipc'
import type { OfficeUpdateProgressEvent, OfficeUpdateState } from './pixel-channels'

const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex')

interface FakeRoute {
  status: number
  body: Buffer
  headers?: Record<string, string>
  /** 写出这么多字节后断开连接（不发 end，只发 aborted）：模拟下载中途断连。 */
  abortAfter?: number
  /** 只回响应头、正文迟迟不来：请求保持在途，直到 flushHangs() 收尾。 */
  hang?: boolean
}

class FakeNet {
  readonly routes = new Map<string, FakeRoute>()
  /** 同一 URL 按请求次序依次返回的路由（最后一个重复使用）：模拟先 503 后 200、先断连后 206。 */
  readonly sequences = new Map<string, FakeRoute[]>()
  readonly requests: { url: string; headers: Record<string, string> }[] = []
  /** 挂起中的响应（hang 路由）的收尾函数。 */
  private readonly hanging: (() => void)[] = []

  routeSequence(url: string, routes: (Omit<FakeRoute, 'body'> & { body: Buffer | string })[]): void {
    this.sequences.set(
      url,
      routes.map((r) => ({ ...r, body: Buffer.isBuffer(r.body) ? r.body : Buffer.from(r.body, 'utf8') }))
    )
  }

  route(url: string, body: Buffer | string, status = 200, headers?: Record<string, string>): void {
    this.routes.set(url, { status, body: Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8'), headers })
  }

  redirect(url: string, location: string, status = 302): void {
    this.routes.set(url, { status, body: Buffer.alloc(0), headers: { Location: location } })
  }

  /** 让路由只回响应头、不回正文，请求保持在途。 */
  hang(url: string, body: Buffer | string, status = 200): void {
    this.routes.set(url, { status, body: Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8'), hang: true })
  }

  /** 给所有挂起中的响应补上正文与 end；返回收尾的个数。 */
  flushHangs(): number {
    const pending = this.hanging.splice(0)
    for (const finish of pending) finish()
    return pending.length
  }

  factory(): (options: { method: 'GET'; url: string }) => OfficeHttpRequest {
    return ({ url }) => {
      const headers: Record<string, string> = {}
      this.requests.push({ url, headers })
      let onResponse: ((res: unknown) => void) | null = null
      let onError: ((err: Error) => void) | null = null
      let aborted = false
      const req: OfficeHttpRequest = {
        setHeader: (name, value) => {
          headers[name] = value
        },
        on: ((event: 'response' | 'error', listener: (arg: unknown) => void) => {
          if (event === 'response') onResponse = listener
          if (event === 'error') onError = listener as (err: Error) => void
        }) as OfficeHttpRequest['on'],
        abort: () => {
          aborted = true
        },
        end: () => {
          queueMicrotask(() => {
            if (aborted) return
            const seq = this.sequences.get(url)
            const route = seq && seq.length > 0 ? (seq.length > 1 ? seq.shift()! : seq[0]!) : this.routes.get(url)
            if (!route) {
              onError?.(new Error('not found'))
              return
            }
            const resListeners: Record<string, (arg?: unknown) => void> = {}
            const res = {
              statusCode: route.status,
              headers: route.headers ?? {},
              on: (ev: string, l: (arg?: unknown) => void) => {
                resListeners[ev] = l
              }
            }
            onResponse?.(res)
            if (aborted) return
            if (route.hang) {
              this.hanging.push(() => {
                if (aborted) return
                if (route.status >= 200 && route.status < 300 && route.body.length > 0) {
                  resListeners['data']?.(route.body)
                }
                resListeners['end']?.()
              })
              return
            }
            if (route.abortAfter !== undefined) {
              resListeners['data']?.(route.body.subarray(0, route.abortAfter))
              resListeners['aborted']?.()
              return
            }
            if (route.status >= 200 && route.status < 300 && route.body.length > 0) {
              resListeners['data']?.(route.body)
            }
            if (!aborted) {
              resListeners['end']?.()
            }
          })
        }
      }
      return req
    }
  }
}

const tempRoots: string[] = []
function makeWorkDir(): { userDataDir: string; tempDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'office-update-ipc-test-'))
  tempRoots.push(root)
  return { userDataDir: join(root, 'userData'), tempDir: join(root, 'tmp') }
}

afterEach(() => {
  while (tempRoots.length > 0) {
    rmSync(tempRoots.pop()!, { recursive: true, force: true })
  }
})

const GOOD_FILE = 'dsh-office_1.18.0_linux_amd64.AppImage'
const GOOD_BODY = Buffer.from('fake-appimage-binary-payload-v1.18.0')

describe('OfficeUpdateService（独立更新源、零 cookie、sha256 与单次安装）', () => {
  it('正式环境仅允许 HTTPS 更新源，支持保存与清除；请求不带 Cookie/Authorization', async () => {
    const { userDataDir, tempDir } = makeWorkDir()
    const net = new FakeNet()
    const service = new OfficeUpdateService({
      appName: 'DSH Office',
      version: '1.17.0',
      platform: 'linux',
      userDataDir,
      tempDir,
      allowHttpLoopback: false,
      getDiagEndpoint: () => 'https://diag.example.test/',
      requestFactory: net.factory(),
      installExecutor: async () => ({ ok: true, mode: 'revealed-in-folder' })
    })

    expect(service.setUpdateSource('http://127.0.0.1:8080')).toEqual({ ok: false, reason: 'https-only' })
    expect(service.setUpdateSource('https://u:p@updates.example.test')).toEqual({ ok: false, reason: 'has-credentials' })
    expect(service.setUpdateSource('https://updates.example.test/')).toEqual({
      ok: true,
      sourceUrl: 'https://updates.example.test'
    })
    expect(service.aboutInfo()).toMatchObject({
      appName: 'DSH Office',
      version: '1.17.0',
      platform: 'linux',
      updateSource: 'https://updates.example.test',
      diagEndpoint: 'https://diag.example.test/'
    })

    net.route(
      'https://updates.example.test/latest.json',
      JSON.stringify({
        'office-linux': { version: '1.18.0', file: GOOD_FILE, sha256: sha256(GOOD_BODY), size: GOOD_BODY.length }
      })
    )
    const checked = await service.checkUpdate()
    expect(checked).toMatchObject({ ok: true, status: 'available', candidate: { version: '1.18.0', file: GOOD_FILE } })
    expect(net.requests[0]?.headers['Cookie']).toBeUndefined()
    expect(net.requests[0]?.headers['Authorization']).toBeUndefined()

    expect(service.setUpdateSource('')).toEqual({ ok: true, sourceUrl: null })
    expect(service.aboutInfo().updateSource).toBeNull()
  })

  it('绑定了家里电脑时用家里的更新源，手工填写的保留但不能改（desktop-home-access）', async () => {
    const { userDataDir, tempDir } = makeWorkDir()
    const net = new FakeNet()
    let home: string | null = null
    const service = new OfficeUpdateService({
      appName: 'DSH Office',
      version: '1.17.0',
      platform: 'linux',
      userDataDir,
      tempDir,
      allowHttpLoopback: false,
      getDiagEndpoint: () => '',
      homeSource: () => home,
      requestFactory: net.factory(),
      installExecutor: async () => ({ ok: true, mode: 'revealed-in-folder' })
    })
    service.setUpdateSource('https://updates.example.test/')
    expect(service.aboutInfo().homeBound).toBeUndefined()
    home = 'https://home.test:18791/dsh-updates/'
    service.sourceChanged()
    expect(service.aboutInfo()).toMatchObject({ homeBound: true, updateSource: 'https://updates.example.test' })
    for (const raw of ['https://new.example.test/', '']) expect(service.setUpdateSource(raw)).toEqual({ ok: false, reason: 'home-bound' })
    net.route('https://home.test:18791/dsh-updates/latest.json', JSON.stringify({ 'office-linux': { version: '1.18.0', file: GOOD_FILE, sha256: sha256(GOOD_BODY), size: GOOD_BODY.length } }))
    expect(await service.checkUpdate()).toMatchObject({ ok: true, status: 'available' })
    expect(net.requests.every((r) => r.url.startsWith('https://home.test:18791/dsh-updates/'))).toBe(true)
    home = null
    expect(service.setUpdateSource('')).toEqual({ ok: true, sourceUrl: null })
  })

  it('拒绝跨源重定向、降级重定向与超 256 MiB 上限', async () => {
    const { userDataDir, tempDir } = makeWorkDir()
    const net = new FakeNet()
    const service = new OfficeUpdateService({
      appName: 'DSH Office',
      version: '1.17.0',
      platform: 'linux',
      userDataDir,
      tempDir,
      allowHttpLoopback: false,
      getDiagEndpoint: () => '',
      requestFactory: net.factory(),
      installExecutor: async () => ({ ok: true, mode: 'revealed-in-folder' })
    })
    service.setUpdateSource('https://updates.example.test')

    // 跨源重定向被拒
    net.redirect('https://updates.example.test/latest.json', 'https://evil.example.test/latest.json')
    expect(await service.checkUpdate()).toEqual({ ok: false, code: 'redirect-blocked' })

    // 降级非 HTTPS 重定向被拒
    net.redirect('https://updates.example.test/latest.json', 'http://updates.example.test/latest.json')
    expect(await service.checkUpdate()).toEqual({ ok: false, code: 'redirect-blocked' })

    // 超 256 MiB 上限被拒
    net.route(`https://updates.example.test/${GOOD_FILE}`, Buffer.from('x'), 200, {
      'content-length': String(OFFICE_UPDATE_MAX_BYTES + 1)
    })
    const oversized = await service.downloadUpdate({
      version: '1.18.0',
      file: GOOD_FILE,
      sha256: sha256(GOOD_BODY)
    })
    expect(oversized).toEqual({ ok: false, code: 'size-exceeded' })
  })

  it('sha256 不匹配立即删除临时文件并拒绝安装；合法包校验通过且 downloadId 至多执行一次，伪造 id 被拒', async () => {
    const { userDataDir, tempDir } = makeWorkDir()
    const net = new FakeNet()
    const installed: string[] = []
    const executor: OfficeInstallExecutor = async ({ filePath }) => {
      installed.push(filePath)
      return { ok: true, mode: 'revealed-in-folder' }
    }
    const service = new OfficeUpdateService({
      appName: 'DSH Office',
      version: '1.17.0',
      platform: 'linux',
      userDataDir,
      tempDir,
      allowHttpLoopback: true,
      getDiagEndpoint: () => '',
      requestFactory: net.factory(),
      installExecutor: executor
    })
    service.setUpdateSource('http://127.0.0.1:18080')

    // 篡改包 → sha256-mismatch 且临时文件已删
    net.route(`http://127.0.0.1:18080/${GOOD_FILE}`, Buffer.from('tampered-bytes'), 200, { 'content-length': '14' })
    const bad = await service.downloadUpdate({ version: '1.18.0', file: GOOD_FILE, sha256: sha256(GOOD_BODY) })
    expect(bad).toEqual({ ok: false, code: 'sha256-mismatch' })
    expect(readdirSync(tempDir)).toEqual([])

    // 伪造 downloadId 被拒
    expect(await service.installUpdate('forged-id-123')).toEqual({ ok: false, code: 'invalid-download' })

    // 合法包 → 校验通过 → 首次安装成功 → 第二次重复消费被拒
    net.route(`http://127.0.0.1:18080/${GOOD_FILE}`, GOOD_BODY, 200, { 'content-length': String(GOOD_BODY.length) })
    const ok = await service.downloadUpdate({ version: '1.18.0', file: GOOD_FILE, sha256: sha256(GOOD_BODY) })
    expect(ok.ok).toBe(true)
    if (!ok.ok) return
    expect(await service.installUpdate(ok.downloadId)).toEqual({ ok: true, mode: 'revealed-in-folder' })
    expect(installed).toHaveLength(1)
    expect(await service.installUpdate(ok.downloadId)).toEqual({ ok: false, code: 'invalid-download' })

    // 磁盘文件在安装前被篡改 → 复核 sha256 拒绝执行
    const ok2 = await service.downloadUpdate({ version: '1.18.0', file: GOOD_FILE, sha256: sha256(GOOD_BODY) })
    expect(ok2.ok).toBe(true)
    if (!ok2.ok) return
    const saved = readdirSync(tempDir).find((f) => f.startsWith(ok2.downloadId))!
    writeFileSync(join(tempDir, saved), 'tampered-after-download')
    expect(await service.installUpdate(ok2.downloadId)).toEqual({ ok: false, code: 'sha256-mismatch' })
    expect(existsSync(join(tempDir, saved))).toBe(false)
  })
})

describe('createDefaultInstallExecutor（平台分支与边界）', () => {
  it('Linux AppImage 有 APPIMAGE 且可写：先复制到目标同目录临时文件 → chmod +x → 原子 rename → relaunch + exit(0)', async () => {
    const ops: string[] = []
    const fs: OfficeInstallFs = {
      accessWritable: (d) => ops.push(`access:${d}`),
      copyFile: (s, d) => ops.push(`copy:${s}->${d}`),
      chmod: (_p, m) => ops.push(`chmod:${m.toString(8)}`),
      rename: (_s, d) => ops.push(`rename->${d}`),
      unlink: (p) => ops.push(`unlink:${p}`)
    }
    const relaunch = vi.fn()
    const exit = vi.fn()
    const reveal = vi.fn()
    const exec = createDefaultInstallExecutor({
      fs,
      env: { APPIMAGE: '/opt/apps/DSH-Office.AppImage' },
      showItemInFolder: reveal,
      relaunch,
      exit
    })
    const res = await exec({ action: { kind: 'linux-appimage-replace' }, filePath: '/tmp/new.AppImage' })
    expect(res).toEqual({ ok: true, mode: 'appimage-replaced' })
    expect(ops[0]).toBe('access:/opt/apps')
    expect(ops[1]).toMatch(/^copy:\/tmp\/new\.AppImage->\/opt\/apps\/\.dsh-office-update-/)
    expect(ops[2]).toBe('chmod:755')
    expect(ops[3]).toBe('rename->/opt/apps/DSH-Office.AppImage')
    expect(relaunch).toHaveBeenCalledTimes(1)
    expect(exit).toHaveBeenCalledWith(0)
    expect(reveal).not.toHaveBeenCalled()
  })

  it('无 APPIMAGE、目标目录不可写、deb 与 Windows/macOS 统一回退 showItemInFolder', async () => {
    const reveal = vi.fn()
    const relaunch = vi.fn()
    const exit = vi.fn()

    const execNoEnv = createDefaultInstallExecutor({ env: {}, showItemInFolder: reveal, relaunch, exit })
    expect(await execNoEnv({ action: { kind: 'linux-appimage-replace' }, filePath: '/tmp/a.AppImage' })).toEqual({
      ok: true,
      mode: 'revealed-in-folder'
    })

    const execReadOnly = createDefaultInstallExecutor({
      fs: {
        accessWritable: () => {
          throw new Error('EACCES')
        },
        copyFile: () => {},
        chmod: () => {},
        rename: () => {},
        unlink: () => {}
      },
      env: { APPIMAGE: '/readonly/DSH-Office.AppImage' },
      showItemInFolder: reveal,
      relaunch,
      exit
    })
    expect(await execReadOnly({ action: { kind: 'linux-appimage-replace' }, filePath: '/tmp/b.AppImage' })).toEqual({
      ok: true,
      mode: 'revealed-in-folder'
    })

    expect(await execNoEnv({ action: { kind: 'linux-deb-open-dir' }, filePath: '/tmp/c.deb' })).toEqual({
      ok: true,
      mode: 'revealed-in-folder'
    })
    expect(await execNoEnv({ action: { kind: 'win-silent-with-fallback' }, filePath: '/tmp/d.exe' })).toEqual({
      ok: true,
      mode: 'revealed-in-folder'
    })
    expect(await execNoEnv({ action: { kind: 'macos-replace' }, filePath: '/tmp/e.dmg' })).toEqual({
      ok: true,
      mode: 'revealed-in-folder'
    })
    expect(reveal).toHaveBeenCalledTimes(5)
    expect(relaunch).not.toHaveBeenCalled()
    expect(exit).not.toHaveBeenCalled()
  })
})

describe('isAllowedPixelSender（仅像素页可调用）', () => {
  it('允许 app://local/pixel.html，拒绝 settings 与外源页面', () => {
    const allowed = ['app://local']
    expect(isAllowedPixelSender({ senderFrame: { url: 'app://local/pixel.html' } } as unknown as IpcMainInvokeEvent, allowed)).toBe(true)
    expect(isAllowedPixelSender({ senderFrame: { url: 'app://local/index.html?view=settings' } } as unknown as IpcMainInvokeEvent, allowed)).toBe(false)
    expect(isAllowedPixelSender({ senderFrame: { url: 'https://evil.example.test/pixel.html' } } as unknown as IpcMainInvokeEvent, allowed)).toBe(false)
  })

})

// ── 自动重试 / 断点续传 / 自动流程（office-update-auto-retry-resume）────────────────
describe('OfficeUpdateService（自动重试、断点续传与自动流程）', () => {
  /** 续传用例用的 1000 字节安装包（GOOD_BODY 只有 36 字节，不够切断）。 */
  const BIG_BODY = Buffer.concat([GOOD_BODY, Buffer.alloc(964, 0x5a)])

  /** 假调度器：不真实等待，按到期时间排队，测试推进时钟触发。 */
  class FakeScheduler {
    private seq = 0
    private queue: { at: number; run: () => void; id: number }[] = []
    now = 1_700_000_000_000
    readonly nowFn = (): number => this.now
    readonly schedule = (delayMs: number, run: () => void): (() => void) => {
      const id = ++this.seq
      this.queue.push({ at: this.now + delayMs, run, id })
      return () => {
        this.queue = this.queue.filter((e) => e.id !== id)
      }
    }
    pending(): number {
      return this.queue.length
    }
    nextDelay(): number | null {
      return this.queue.length > 0 ? Math.min(...this.queue.map((e) => e.at)) - this.now : null
    }
    /** 把时钟推进到最早到期的定时器并执行它。 */
    async advance(): Promise<void> {
      const next = this.queue.sort((a, b) => a.at - b.at)[0]
      if (!next) return
      this.now = next.at
      this.queue = this.queue.filter((e) => e.id !== next.id)
      next.run()
      await settle()
    }
  }

  async function settle(): Promise<void> {
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  }

  /** 轮询直到状态进入指定阶段（自动流程是 fire-and-forget）。 */
  async function untilPhase(service: OfficeUpdateService, phase: OfficeUpdateState['phase'], rounds = 40): Promise<OfficeUpdateState> {
    for (let i = 0; i < rounds; i++) {
      const st = service.getUpdateState()
      if (st && st.phase === phase) return st
      await settle()
    }
    throw new Error(`state never reached ${phase}: ${JSON.stringify(service.getUpdateState())}`)
  }

  /** 连续重复的阶段（逐字节进度会连发多条 downloading）折成一条再比对。 */
  function collapse(phases: OfficeUpdateProgressEvent['phase'][]): OfficeUpdateProgressEvent['phase'][] {
    return phases.filter((ph, i) => i === 0 || ph !== phases[i - 1])
  }

  function autoService(net: FakeNet, sched: FakeScheduler, overrides: Partial<OfficeUpdateServiceDeps> = {}): { service: OfficeUpdateService; events: OfficeUpdateProgressEvent[]; userDataDir: string; tempDir: string } {
    const { userDataDir, tempDir } = makeWorkDir()
    const events: OfficeUpdateProgressEvent[] = []
    const service = new OfficeUpdateService({
      appName: 'DSH Office',
      version: '1.17.0',
      platform: 'linux',
      userDataDir,
      tempDir,
      allowHttpLoopback: false,
      getDiagEndpoint: () => '',
      requestFactory: net.factory(),
      installExecutor: async () => ({ ok: true, mode: 'revealed-in-folder' }),
      emitProgress: (e) => events.push(e),
      now: sched.nowFn,
      scheduleRetry: sched.schedule,
      ...overrides
    })
    return { service, events, userDataDir, tempDir }
  }

  const SRC = 'https://updates.example.test'
  const manifest = (body: Buffer, version = '1.18.0'): string =>
    JSON.stringify({ 'office-linux': { version, file: GOOD_FILE, sha256: sha256(body), size: body.length } })

  it('临时失败自动退避重试：latest.json 连续 503 两次后 200，检查按 1s/2s 退避重试并成功；手动检查发现新版本不自动下载', async () => {
    const net = new FakeNet()
    const sched = new FakeScheduler()
    const { service, events } = autoService(net, sched)
    service.setUpdateSource(SRC)
    net.routeSequence(`${SRC}/latest.json`, [
      { status: 503, body: Buffer.from('busy') },
      { status: 503, body: Buffer.from('busy') },
      { status: 200, body: manifest(GOOD_BODY) }
    ])
    net.route(`${SRC}/${GOOD_FILE}`, GOOD_BODY)
    const pending = service.checkUpdate()
    await settle()
    expect(sched.pending()).toBe(1)
    expect(sched.nextDelay()).toBe(1000)
    await sched.advance()
    expect(sched.pending()).toBe(1)
    expect(sched.nextDelay()).toBe(2000)
    await sched.advance()
    const result = await pending
    expect(result).toMatchObject({ ok: true, status: 'available', candidate: { version: '1.18.0' } })
    const retrying = events.filter((e) => e.phase === 'retrying')
    expect(retrying.map((e) => [e.attempt, e.nextRetryMs, e.code])).toEqual([
      [1, 1000, 'http-5xx'],
      [2, 2000, 'http-5xx']
    ])
    expect(events.map((e) => e.phase)).toEqual(['checking', 'retrying', 'retrying', 'available'])
    expect(net.requests.filter((r) => r.url.endsWith('latest.json'))).toHaveLength(3)
    expect(net.requests.some((r) => r.url.endsWith(GOOD_FILE))).toBe(false) // 手动检查不自动下载
    expect(sched.now).toBe(1_700_000_000_000 + 3000) // 退避是假时钟推进的，没有真实等待
  })

  it('下载中断后 Range 续传：首次写入 60 字节后断连，重试带 Range 与 If-Range，206 追加后校验通过', async () => {
    const net = new FakeNet()
    const sched = new FakeScheduler()
    const { service, events, tempDir } = autoService(net, sched)
    service.setUpdateSource(SRC)
    const cut = 600
    net.routeSequence(`${SRC}/${GOOD_FILE}`, [
      { status: 200, body: BIG_BODY, headers: { etag: '"v1"', 'content-length': String(BIG_BODY.length) }, abortAfter: cut },
      {
        status: 206,
        body: BIG_BODY.subarray(cut),
        headers: { etag: '"v1"', 'content-range': `bytes ${cut}-${BIG_BODY.length - 1}/${BIG_BODY.length}` }
      }
    ])
    const pending = service.downloadUpdate({ version: '1.18.0', file: GOOD_FILE, sha256: sha256(BIG_BODY), size: BIG_BODY.length })
    await settle()
    expect(sched.pending()).toBe(1)
    expect(existsSync(join(tempDir, `${service.getUpdateState()!.downloadId!}-${GOOD_FILE}`))).toBe(true) // 部分文件保留
    expect(service.getUpdateState()).toMatchObject({ phase: 'retrying', attempt: 1, nextRetryMs: 1000, code: 'network', receivedBytes: cut })
    await sched.advance()
    const result = await pending
    expect(result).toMatchObject({ ok: true, version: '1.18.0', actionKind: 'linux-appimage-replace' })
    const fileRequests = net.requests.filter((r) => r.url.endsWith(GOOD_FILE))
    expect(fileRequests.map((r) => [r.headers['Range'], r.headers['If-Range']])).toEqual([
      [undefined, undefined],
      [`bytes=${cut}-`, '"v1"']
    ])
    expect(collapse(events.map((e) => e.phase))).toEqual(['downloading', 'retrying', 'downloading', 'verifying', 'verified'])
    expect(service.getUpdateState()).toMatchObject({ phase: 'verified', percent: 100, receivedBytes: BIG_BODY.length, totalBytes: BIG_BODY.length })
  })

  it('服务端忽略 Range 时从头重下：重试带 Range 但服务端回 200，截断重写整个文件后校验通过', async () => {
    const net = new FakeNet()
    const sched = new FakeScheduler()
    const { service, tempDir } = autoService(net, sched)
    service.setUpdateSource(SRC)
    const cut = 600
    net.routeSequence(`${SRC}/${GOOD_FILE}`, [
      { status: 200, body: BIG_BODY, headers: { etag: '"v1"' }, abortAfter: cut },
      { status: 200, body: BIG_BODY, headers: { etag: '"v1"' } }
    ])
    const pending = service.downloadUpdate({ version: '1.18.0', file: GOOD_FILE, sha256: sha256(BIG_BODY) })
    await settle()
    await sched.advance()
    expect(await pending).toMatchObject({ ok: true })
    expect(net.requests.filter((r) => r.url.endsWith(GOOD_FILE))[1]?.headers['Range']).toBe(`bytes=${cut}-`)
    const file = join(tempDir, `${service.getUpdateState()!.downloadId!}-${GOOD_FILE}`)
    expect(existsSync(file)).toBe(true)
    expect(sha256(readFileSync(file))).toBe(sha256(BIG_BODY)) // 不是 60 字节 + 整份的拼接
  })

  it('校验器变化时从头重下：重试带 If-Range "v1" 却收到 ETag "v2" 的 206，丢弃旧部分从头重下（之后以 "v2" 续传直至完整）', async () => {
    const net = new FakeNet()
    const sched = new FakeScheduler()
    const { service, tempDir } = autoService(net, sched)
    service.setUpdateSource(SRC)
    const cut = 600
    const rest = BIG_BODY.subarray(cut)
    net.routeSequence(`${SRC}/${GOOD_FILE}`, [
      { status: 200, body: BIG_BODY, headers: { etag: '"v1"' }, abortAfter: cut },
      { status: 206, body: rest, headers: { etag: '"v2"', 'content-range': `bytes ${cut}-${BIG_BODY.length - 1}/${BIG_BODY.length}` } },
      { status: 200, body: BIG_BODY, headers: { etag: '"v2"' } }
    ])
    const pending = service.downloadUpdate({ version: '1.18.0', file: GOOD_FILE, sha256: sha256(BIG_BODY), size: BIG_BODY.length })
    await settle()
    await sched.advance() // 第二次：206 但 ETag 变了 → restart 写入 rest，未收齐 → network → retrying
    await settle()
    await sched.advance() // 第三次：以 "v2" 续传，服务端 200 整份 → restart 写整份 → 完整
    expect(await pending).toMatchObject({ ok: true })
    const fileRequests = net.requests.filter((r) => r.url.endsWith(GOOD_FILE))
    expect(fileRequests.map((r) => [r.headers['Range'], r.headers['If-Range']])).toEqual([
      [undefined, undefined],
      [`bytes=${cut}-`, '"v1"'],
      [`bytes=${rest.length}-`, '"v2"']
    ])
    const file = join(tempDir, `${service.getUpdateState()!.downloadId!}-${GOOD_FILE}`)
    expect(sha256(readFileSync(file))).toBe(sha256(BIG_BODY))
  })

  it('联网恢复自动续传与自动检查：离线时下载断连直接进入等待网络并保留部分文件，联网后自动带 Range 续传到已校验；离线失败的自动检查联网后重查并自动下载', async () => {
    // ① 下载：离线 → 断连 → waiting-network；联网 → 续传 → verified
    const net = new FakeNet()
    const sched = new FakeScheduler()
    const { service, events, tempDir } = autoService(net, sched)
    service.setUpdateSource(SRC)
    service.setNetworkOnline(false)
    const cut = 600
    net.routeSequence(`${SRC}/${GOOD_FILE}`, [
      { status: 200, body: BIG_BODY, headers: { etag: '"v1"' }, abortAfter: cut },
      { status: 206, body: BIG_BODY.subarray(cut), headers: { etag: '"v1"', 'content-range': `bytes ${cut}-${BIG_BODY.length - 1}/${BIG_BODY.length}` } }
    ])
    const failed = await service.downloadUpdate({ version: '1.18.0', file: GOOD_FILE, sha256: sha256(BIG_BODY) })
    expect(failed).toEqual({ ok: false, code: 'network' })
    expect(sched.pending()).toBe(0) // 离线：不排退避定时器，直接等待网络
    expect(service.getUpdateState()).toMatchObject({ phase: 'waiting-network', code: 'network', receivedBytes: cut })
    expect(existsSync(join(tempDir, `${service.getUpdateState()!.downloadId!}-${GOOD_FILE}`))).toBe(true)
    service.setNetworkOnline(true)
    const st = await untilPhase(service, 'verified')
    expect(st).toMatchObject({ phase: 'verified', percent: 100 })
    expect(collapse(events.map((e) => e.phase))).toEqual(['downloading', 'waiting-network', 'downloading', 'verifying', 'verified'])
    expect(net.requests.filter((r) => r.url.endsWith(GOOD_FILE))[1]?.headers['Range']).toBe(`bytes=${cut}-`)
    // 再次联网转换：没有等待中的操作，也不重复下载同一已校验候选
    sched.now += OFFICE_UPDATE_AUTO_CHECK_INTERVAL_MS + 1
    net.route(`${SRC}/latest.json`, manifest(BIG_BODY))
    service.setNetworkOnline(false)
    service.setNetworkOnline(true)
    await settle()
    expect(net.requests.filter((r) => r.url.endsWith(GOOD_FILE))).toHaveLength(2)

    // ② 检查：离线 + 503 → waiting-network（自动检查）；联网 → 重查 200 → 自动下载 → verified
    const net2 = new FakeNet()
    const sched2 = new FakeScheduler()
    const second = autoService(net2, sched2)
    second.service.setUpdateSource(SRC)
    second.service.setNetworkOnline(false)
    net2.route(`${SRC}/latest.json`, 'busy', 503)
    net2.route(`${SRC}/${GOOD_FILE}`, BIG_BODY)
    await second.service.startAutoCheck() // 离线：startAutoCheck 直接返回，不发请求
    expect(net2.requests).toHaveLength(0)
    second.service.setNetworkOnline(true) // 在线但没有等待 → 自动检查 → 503 → 离线？不，在线：按退避重试
    await settle()
    expect(net2.requests.filter((r) => r.url.endsWith('latest.json'))).toHaveLength(1)
    expect(second.events.at(-1)?.phase).toBe('retrying')
    // 把时钟推进四次让重试耗尽 → waiting-network；期间把服务标记离线模拟断网
    second.service.setNetworkOnline(false)
    await sched2.advance()
    expect(second.service.getUpdateState()).toMatchObject({ phase: 'waiting-network', code: 'http-5xx' })
    net2.route(`${SRC}/latest.json`, manifest(BIG_BODY))
    second.service.setNetworkOnline(true)
    const st2 = await untilPhase(second.service, 'verified')
    expect(st2).toMatchObject({ phase: 'verified', candidate: { version: '1.18.0' } })
    expect(second.events.map((e) => e.phase)).toContain('available')
  })

  it('自动检查发现新版本自动下载：启动自动检查 → available → 自动下载 → verified；5 分钟内再次触发不重复检查，同候选已校验不重复下载', async () => {
    const net = new FakeNet()
    const sched = new FakeScheduler()
    const { service, events } = autoService(net, sched)
    service.setUpdateSource(SRC)
    net.route(`${SRC}/latest.json`, manifest(GOOD_BODY))
    net.route(`${SRC}/${GOOD_FILE}`, GOOD_BODY)
    service.startAutoCheck()
    const st = await untilPhase(service, 'verified')
    expect(st).toMatchObject({ phase: 'verified', candidate: { version: '1.18.0', file: GOOD_FILE }, actionKind: 'linux-appimage-replace', downloadId: expect.any(String) })
    expect(collapse(events.map((e) => e.phase))).toEqual(['checking', 'available', 'downloading', 'verifying', 'verified'])
    expect(net.requests.filter((r) => r.url.endsWith('latest.json'))).toHaveLength(1)
    // 5 分钟内：回前台 / 联网转换都不再自动检查
    service.onForeground()
    service.setNetworkOnline(false)
    service.setNetworkOnline(true)
    await settle()
    expect(net.requests.filter((r) => r.url.endsWith('latest.json'))).toHaveLength(1)
    // 过了 5 分钟：自动检查再跑一次，发现同一候选已校验 → 不重复下载
    sched.now += OFFICE_UPDATE_AUTO_CHECK_INTERVAL_MS + 1
    service.onForeground()
    await settle()
    await settle()
    expect(net.requests.filter((r) => r.url.endsWith('latest.json'))).toHaveLength(2)
    expect(net.requests.filter((r) => r.url.endsWith(GOOD_FILE))).toHaveLength(1)
  })

  it('进度事件包含重试与等待状态：retrying 带 attempt / nextRetryMs / code，waiting-network 带 code，failed 带分类码；快照同步', async () => {
    const net = new FakeNet()
    const sched = new FakeScheduler()
    const { service, events } = autoService(net, sched)
    service.setUpdateSource(SRC)
    net.routeSequence(`${SRC}/latest.json`, [{ status: 503, body: Buffer.from('x') }, { status: 429, body: Buffer.from('x') }])
    const pending = service.checkUpdate()
    await settle()
    await sched.advance()
    await settle()
    await sched.advance() // 第二次 429 → retrying(attempt 2)
    await settle()
    while (sched.pending() > 0) {
      // 第三次 429 → attempt 3 … 每次推进一个退避定时器，直到 5 次耗尽进入等待网络
      await settle()
      await sched.advance()
    }
    const result = await pending
    expect(result).toMatchObject({ ok: false, code: 'http-429' })
    expect(events.find((e) => e.phase === 'retrying' && e.attempt === 1)).toMatchObject({ nextRetryMs: 1000, code: 'http-5xx' })
    expect(events.find((e) => e.phase === 'retrying' && e.attempt === 2)).toMatchObject({ nextRetryMs: 2000, code: 'http-429' })
    expect(events.at(-1)).toMatchObject({ phase: 'waiting-network', code: 'http-429', attempt: 5 })
    expect(service.getUpdateState()).toMatchObject({ phase: 'waiting-network', code: 'http-429', attempt: 5 })
    expect(net.requests.filter((r) => r.url.endsWith('latest.json'))).toHaveLength(5)
    // 非临时失败：failed 带分类码（先清掉 429 的序列路由，序列优先于普通路由）
    net.sequences.clear()
    net.route(`${SRC}/latest.json`, 'nope', 404)
    expect(await service.checkUpdate()).toEqual({ ok: false, code: 'http-4xx' })
    expect(events.at(-1)).toMatchObject({ phase: 'failed', code: 'http-4xx' })
  })

  it('关于信息包含更新状态快照：没有更新活动时省略 update，verified 后快照带 downloadId / candidate / actionKind / 100%', async () => {
    const net = new FakeNet()
    const sched = new FakeScheduler()
    const { service } = autoService(net, sched)
    expect(service.aboutInfo().update).toBeUndefined()
    expect(service.getUpdateState()).toBeNull()
    service.setUpdateSource(SRC)
    net.route(`${SRC}/latest.json`, manifest(GOOD_BODY))
    net.route(`${SRC}/${GOOD_FILE}`, GOOD_BODY)
    service.startAutoCheck()
    const st = await untilPhase(service, 'verified')
    expect(service.aboutInfo().update).toEqual(st)
    expect(service.aboutInfo()).toMatchObject({ appName: 'DSH Office', version: '1.17.0', updateSource: SRC, update: { phase: 'verified', percent: 100 } })
    // 换源：清掉等待与快照，且不立即自动下载
    service.setUpdateSource('https://other.example.test')
    expect(service.getUpdateState()).toBeNull()
    expect(service.aboutInfo().update).toBeUndefined()
    expect(net.requests.filter((r) => r.url.includes('other.example.test'))).toHaveLength(0)
  })

  it('404 与 403 不重试：检查与下载遇到 404 / 403 立即按 http-4xx 失败，只请求一次，下载的临时文件被删除', async () => {
    for (const status of [404, 403]) {
      const net = new FakeNet()
      const sched = new FakeScheduler()
      const { service, events, tempDir } = autoService(net, sched)
      service.setUpdateSource(SRC)
      net.route(`${SRC}/latest.json`, 'nope', status)
      expect(await service.checkUpdate()).toEqual({ ok: false, code: 'http-4xx' })
      expect(net.requests).toHaveLength(1)
      expect(sched.pending()).toBe(0)
      expect(events.map((e) => e.phase)).toEqual(['checking', 'failed'])
      net.route(`${SRC}/${GOOD_FILE}`, 'nope', status)
      expect(await service.downloadUpdate({ version: '1.18.0', file: GOOD_FILE, sha256: sha256(GOOD_BODY) })).toEqual({ ok: false, code: 'http-4xx' })
      expect(net.requests.filter((r) => r.url.endsWith(GOOD_FILE))).toHaveLength(1)
      expect(sched.pending()).toBe(0)
      expect(readdirSync(tempDir)).toEqual([])
      expect(service.getUpdateState()).toMatchObject({ phase: 'failed', code: 'http-4xx' })
    }
  })

  it('重定向后断连再 Range 续传：同源 302 之后的下载中途断连，重试仍带 Range / If-Range 续传到完整，进度与字节数记在同一次下载上', async () => {
    const net = new FakeNet()
    const sched = new FakeScheduler()
    const { service, events, tempDir } = autoService(net, sched)
    service.setUpdateSource(SRC)
    const cut = 600
    const REAL = `${SRC}/pkgs/${GOOD_FILE}`
    net.redirect(`${SRC}/${GOOD_FILE}`, REAL, 302)
    net.routeSequence(REAL, [
      { status: 200, body: BIG_BODY, headers: { etag: '"v1"', 'content-length': String(BIG_BODY.length) }, abortAfter: cut },
      { status: 206, body: BIG_BODY.subarray(cut), headers: { etag: '"v1"', 'content-range': `bytes ${cut}-${BIG_BODY.length - 1}/${BIG_BODY.length}` } }
    ])
    const pending = service.downloadUpdate({ version: '1.18.0', file: GOOD_FILE, sha256: sha256(BIG_BODY), size: BIG_BODY.length })
    await settle()
    expect(sched.pending()).toBe(1)
    expect(service.getUpdateState()).toMatchObject({ phase: 'retrying', attempt: 1, receivedBytes: cut }) // 重定向之后写入的字节记在原下载上
    await sched.advance()
    while (sched.pending() > 0) {
      // 续传失效时每次重试都拿不到完整文件，会一路退避到耗尽；续传正常则第一次就完整，不进这个循环
      await settle()
      await sched.advance()
    }
    const result = await pending
    expect(result).toMatchObject({ ok: true, version: '1.18.0', actionKind: 'linux-appimage-replace' })
    expect(net.requests.filter((r) => r.url === REAL).map((r) => [r.headers['Range'], r.headers['If-Range']])).toEqual([
      [undefined, undefined],
      [`bytes=${cut}-`, '"v1"']
    ])
    expect(
      events.filter((e) => e.phase === 'verifying' || e.phase === 'verified').map((e) => [e.phase, e.receivedBytes, e.totalBytes])
    ).toEqual([
      ['verifying', BIG_BODY.length, BIG_BODY.length],
      ['verified', BIG_BODY.length, BIG_BODY.length]
    ])
    const file = join(tempDir, `${service.getUpdateState()!.downloadId!}-${GOOD_FILE}`)
    expect(sha256(readFileSync(file))).toBe(sha256(BIG_BODY))
  })

  it('退避期清源后前台不再触发旧检查：检查停在退避等待时清源，被取消的那次检查不能把等待标记写回去，之后回前台不会重跑它', async () => {
    const net = new FakeNet()
    const sched = new FakeScheduler()
    const { service } = autoService(net, sched)
    service.setUpdateSource(SRC)
    net.route(`${SRC}/latest.json`, 'busy', 503)
    void service.checkUpdate() // 停在第一次 503 之后的退避里
    await settle()
    expect(sched.pending()).toBe(1)
    expect(service.getUpdateState()).toMatchObject({ phase: 'retrying', attempt: 1 })
    // 清源后立刻重新设源（同一段同步代码里完成，微任务还没跑）；被取消的检查要到下一个微任务才醒来
    expect(service.setUpdateSource('')).toEqual({ ok: true, sourceUrl: null })
    expect(service.setUpdateSource(SRC)).toEqual({ ok: true, sourceUrl: SRC })
    await settle()
    expect(sched.pending()).toBe(0)
    // 时钟拨到起点附近：重新设源把 lastAutoCheckAt 归零，「还没到 5 分钟」让回前台的自动检查命中节流——
    // 这时若还发请求，只可能是被取消的旧检查留下的等待标记
    sched.now = 1000
    net.route(`${SRC}/latest.json`, manifest(GOOD_BODY))
    service.onForeground()
    await settle()
    await settle()
    expect(net.requests.filter((r) => r.url.endsWith('latest.json'))).toHaveLength(1) // 只有退避前那一次
  })

  it('连续前台触发不并发检查：等待中的手动检查被回前台恢复时先摘掉等待标记，在途期间再回前台不重复发请求（过了节流窗也不另起一次）', async () => {
    const net = new FakeNet()
    const sched = new FakeScheduler()
    const { service } = autoService(net, sched)
    service.setUpdateSource(SRC)
    // 手动检查 503 五次耗尽 → waiting-network，留下「等待中的手动检查」
    net.route(`${SRC}/latest.json`, 'busy', 503)
    const exhausted = service.checkUpdate()
    await settle()
    while (sched.pending() > 0) {
      await sched.advance()
      await settle()
    }
    expect(await exhausted).toEqual({ ok: false, code: 'http-5xx' })
    expect(service.getUpdateState()).toMatchObject({ phase: 'waiting-network', code: 'http-5xx' })
    const before = net.requests.length
    // latest.json 迟迟不回正文：恢复的检查停在在途
    net.hang(`${SRC}/latest.json`, manifest(GOOD_BODY))
    service.onForeground()
    service.onForeground()
    await settle()
    expect(net.requests.length - before).toBe(1) // 第二次回前台：等待标记已摘，不重复恢复
    expect(service.getUpdateState()).toMatchObject({ phase: 'checking' })
    // 在途检查还没回来，这时过了节流窗再回前台：只能靠在途检查锁拦住
    sched.now += OFFICE_UPDATE_AUTO_CHECK_INTERVAL_MS + 1
    service.onForeground()
    await settle()
    expect(net.requests.length - before).toBe(1)
    expect(net.flushHangs()).toBe(1)
    await settle()
    expect(service.getUpdateState()).toMatchObject({ phase: 'available' }) // 手动检查的恢复：不自动下载
    expect(net.requests.filter((r) => r.url.endsWith(GOOD_FILE))).toHaveLength(0)
  })

  it('退避期手动下载不误报 busy：自动下载停在退避等待时点手动下载，接住同一次下载续传到已校验，而不是打断之后又报 busy', async () => {
    const net = new FakeNet()
    const sched = new FakeScheduler()
    const { service, events } = autoService(net, sched)
    service.setUpdateSource(SRC)
    const cut = 600
    net.route(`${SRC}/latest.json`, manifest(BIG_BODY))
    net.routeSequence(`${SRC}/${GOOD_FILE}`, [
      { status: 200, body: BIG_BODY, headers: { etag: '"v1"' }, abortAfter: cut },
      { status: 206, body: BIG_BODY.subarray(cut), headers: { etag: '"v1"', 'content-range': `bytes ${cut}-${BIG_BODY.length - 1}/${BIG_BODY.length}` } }
    ])
    service.startAutoCheck()
    await untilPhase(service, 'retrying')
    expect(sched.pending()).toBe(1)
    const auto = service.getUpdateState()!.downloadId!
    const manual = service.downloadUpdate({ version: '1.18.0', file: GOOD_FILE, sha256: sha256(BIG_BODY), size: BIG_BODY.length })
    await settle()
    expect(sched.pending()).toBe(0) // 旧下载的退避定时器已被这次手动下载取消
    const result = await manual
    expect(result).toMatchObject({ ok: true, downloadId: auto }) // 同一次下载接着续传
    expect(net.requests.filter((r) => r.url.endsWith(GOOD_FILE))[1]?.headers['Range']).toBe(`bytes=${cut}-`)
    expect(events.filter((e) => e.phase === 'failed')).toHaveLength(0)
  })

  it('等待续传时手动检查不清等待：下载停在等待网络后手动检查成功，待续传的下载仍留着，联网后照旧自动续传', async () => {
    const net = new FakeNet()
    const sched = new FakeScheduler()
    const { service, tempDir } = autoService(net, sched)
    service.setUpdateSource(SRC)
    const cut = 600
    net.routeSequence(`${SRC}/${GOOD_FILE}`, [
      { status: 200, body: BIG_BODY, headers: { etag: '"v1"' }, abortAfter: cut },
      { status: 206, body: BIG_BODY.subarray(cut), headers: { etag: '"v1"', 'content-range': `bytes ${cut}-${BIG_BODY.length - 1}/${BIG_BODY.length}` } }
    ])
    service.setNetworkOnline(false)
    expect(await service.downloadUpdate({ version: '1.18.0', file: GOOD_FILE, sha256: sha256(BIG_BODY) })).toEqual({ ok: false, code: 'network' })
    expect(service.getUpdateState()).toMatchObject({ phase: 'waiting-network', receivedBytes: cut })
    // 手动检查成功（同一候选）：不自动下载，也不丢掉等待续传的那次下载
    net.route(`${SRC}/latest.json`, manifest(BIG_BODY))
    expect(await service.checkUpdate()).toMatchObject({ ok: true, status: 'available' })
    expect(readdirSync(tempDir)).toHaveLength(1) // 部分文件还在
    // 联网：接着续传到已校验
    service.setNetworkOnline(true)
    const st = await untilPhase(service, 'verified')
    expect(st).toMatchObject({ phase: 'verified', receivedBytes: BIG_BODY.length })
    expect(net.requests.filter((r) => r.url.endsWith(GOOD_FILE))[1]?.headers['Range']).toBe(`bytes=${cut}-`)
  })

  it('换源后在途检查的结果作废：自动检查的请求还没回来时换了源，旧清单回来了也不落地、不自动下载', async () => {
    const net = new FakeNet()
    const sched = new FakeScheduler()
    const { service } = autoService(net, sched)
    service.setUpdateSource(SRC)
    net.hang(`${SRC}/latest.json`, manifest(GOOD_BODY))
    net.route(`https://other.example.test/${GOOD_FILE}`, GOOD_BODY)
    service.startAutoCheck()
    await settle()
    expect(net.requests.filter((r) => r.url.endsWith('latest.json'))).toHaveLength(1)
    // 请求在途时换源：快照清空
    expect(service.setUpdateSource('https://other.example.test')).toEqual({ ok: true, sourceUrl: 'https://other.example.test' })
    expect(service.getUpdateState()).toBeNull()
    // 旧源的清单这才回来
    expect(net.flushHangs()).toBe(1)
    await settle()
    await settle()
    expect(service.getUpdateState()).toBeNull() // 旧结果不落地
    expect(net.requests.filter((r) => r.url.endsWith(GOOD_FILE))).toHaveLength(0) // 更不会拿新源的地址去下旧清单的包
  })
})

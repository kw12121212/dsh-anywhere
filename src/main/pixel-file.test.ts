import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import type { RequestFactory, TransportRequest, TransportResponse } from './dsbot/transport'
import { fetchHarnessFile, isAllowedApiFilePath } from './pixel-file'

function fakeFactory(
  handler: (url: string) => { status: number; headers?: Record<string, string>; body?: Buffer }
): { create: RequestFactory; urls: string[] } {
  const urls: string[] = []
  const create: RequestFactory = (options) => {
    urls.push(options.url)
    const req = new EventEmitter() as unknown as TransportRequest & EventEmitter
    req.setHeader = () => {}
    req.write = () => {}
    req.abort = () => {}
    req.end = () => {
      queueMicrotask(() => {
        const out = handler(options.url)
        const res = new EventEmitter() as unknown as TransportResponse & EventEmitter
        res.statusCode = out.status
        res.headers = out.headers ?? {}
        req.emit('response', res)
        if (out.body && out.body.length > 0) {
          res.emit('data', out.body)
        }
        res.emit('end')
      })
    }
    return req
  }
  return { create, urls }
}

describe('pixel-file（主进程 GET /api/file 取字节通道，经 Electron net RequestFactory）', () => {
  it('仅允许 /api/file 路径并拒绝越界与非字符串', () => {
    expect(isAllowedApiFilePath('/api/file?path=/tmp/a.png')).toBe(true)
    expect(isAllowedApiFilePath('/api/bot')).toBe(false)
    expect(isAllowedApiFilePath('/api/file/../secret')).toBe(false)
    expect(isAllowedApiFilePath(null)).toBe(false)
  })

  it('按 RFC 3986 解析仅查询串的同源 302 跳转并返回 200 字节', async () => {
    const { create, urls } = fakeFactory((url) => {
      if (url.endsWith('/api/file?path=%2Ftmp%2Fa.png')) {
        return { status: 302, headers: { location: '?path=%2Ftmp%2Fa.png&v=123' } as Record<string, string> }
      }
      return { status: 200, headers: { 'content-type': 'image/png' } as Record<string, string>, body: Buffer.from([1, 2, 3]) }
    })

    const res = await fetchHarnessFile({
      create,
      baseUrl: 'https://dsh.example.com/',
      filePath: '/api/file?path=%2Ftmp%2Fa.png'
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.mime).toBe('image/png')
      expect(Array.from(res.bytes)).toEqual([1, 2, 3])
      expect(res.base64).toBe(Buffer.from([1, 2, 3]).toString('base64'))
    }
    expect(urls).toEqual([
      'https://dsh.example.com/api/file?path=%2Ftmp%2Fa.png',
      'https://dsh.example.com/api/file?path=%2Ftmp%2Fa.png&v=123'
    ])
  })

  it('遇到跨源 302 Location 直接拒绝返回 cross-origin', async () => {
    const { create, urls } = fakeFactory(() => ({
      status: 302,
      headers: { location: 'https://evil.other.example/leak.png' }
    }))

    const res = await fetchHarnessFile({
      create,
      baseUrl: 'https://dsh.example.com',
      filePath: '/api/file?path=/tmp/a.png'
    })
    expect(res).toEqual({ ok: false, code: 'cross-origin' })
    expect(urls).toHaveLength(1)
  })

  it('跳转次数超限时中止并返回 redirect-limit', async () => {
    const { create } = fakeFactory(() => ({
      status: 302,
      headers: { location: '?path=/tmp/a.png&v=loop' }
    }))
    const res = await fetchHarnessFile({
      create,
      baseUrl: 'https://dsh.example.com',
      filePath: '/api/file?path=/tmp/a.png',
      maxRedirects: 2
    })
    expect(res).toEqual({ ok: false, code: 'redirect-limit' })
  })

  it('413 / 404 / 403 / 401 仅返回结构化错误码（不含中文硬编码）', async () => {
    for (const [status, code] of [
      [413, '413'],
      [404, '404'],
      [403, '403'],
      [401, '401']
    ] as const) {
      const { create } = fakeFactory(() => ({ status }))
      const res = await fetchHarnessFile({
        create,
        baseUrl: 'https://dsh.example.com',
        filePath: '/api/file?path=/tmp/x'
      })
      expect(res).toEqual({ ok: false, code })
    }
  })
})

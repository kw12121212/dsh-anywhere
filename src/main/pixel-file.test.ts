import { describe, expect, it } from 'vitest'
import { fetchHarnessFile, isAllowedApiFilePath, type FetchLike } from './pixel-file'

describe('pixel-file（主进程 GET /api/file 取字节通道）', () => {
  it('仅允许 /api/file 路径并拒绝越界与非字符串', () => {
    expect(isAllowedApiFilePath('/api/file?id=1')).toBe(true)
    expect(isAllowedApiFilePath('/api/bot')).toBe(false)
    expect(isAllowedApiFilePath('/api/file/../secret')).toBe(false)
    expect(isAllowedApiFilePath(null)).toBe(false)
  })

  it('按 RFC 3986 解析相对 302 跳转并在同源时附带 cookie，跨源时不带 cookie', async () => {
    const seen: Array<{ url: string; cookie: string | undefined }> = []
    const fetchMock: FetchLike = async (url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      seen.push({ url, cookie: headers.Cookie })
      if (seen.length === 1) {
        return new Response(null, { status: 302, headers: { location: './blob/abc.png' } })
      }
      if (seen.length === 2) {
        return new Response(null, { status: 302, headers: { location: 'https://cdn.other.example/abc.png' } })
      }
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } })
    }

    const res = await fetchHarnessFile({
      baseUrl: 'https://dsh.example.com/',
      filePath: '/api/file?id=1',
      cookie: 'sid=secret',
      fetchImpl: fetchMock
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.mime).toBe('image/png')
      expect(Array.from(res.bytes)).toEqual([1, 2, 3])
      expect(res.base64).toBe(Buffer.from([1, 2, 3]).toString('base64'))
    }
    expect(seen).toEqual([
      { url: 'https://dsh.example.com/api/file?id=1', cookie: 'sid=secret' },
      { url: 'https://dsh.example.com/api/blob/abc.png', cookie: 'sid=secret' },
      { url: 'https://cdn.other.example/abc.png', cookie: undefined }
    ])
  })

  it('跳转次数超限时中止并返回 too-many-redirects', async () => {
    const fetchMock: FetchLike = async () =>
      new Response(null, { status: 302, headers: { location: '/api/file?loop=1' } })
    const res = await fetchHarnessFile({
      baseUrl: 'https://dsh.example.com',
      filePath: '/api/file?id=loop',
      maxRedirects: 2,
      fetchImpl: fetchMock
    })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.code).toBe('too-many-redirects')
    }
  })

  it('413 / 404 / 403 / 401 分别返回明确错误码与可读文案', async () => {
    for (const [status, code] of [
      [413, 'too-large'],
      [404, 'not-found'],
      [403, 'forbidden'],
      [401, 'unauthorized']
    ] as const) {
      const res = await fetchHarnessFile({
        baseUrl: 'https://dsh.example.com',
        filePath: '/api/file?id=x',
        fetchImpl: async () => new Response(null, { status })
      })
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.code).toBe(code)
      }
    }
  })
})

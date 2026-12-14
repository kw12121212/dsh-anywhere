import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { exchangeToken, openFeed, post } from './transport'
import type { RequestOptions, TransportRequest, TransportResponse } from './transport'

class FakeResponse extends EventEmitter {
  constructor(
    readonly statusCode: number,
    readonly headers: Record<string, string | string[]> = {}
  ) {
    super()
  }
}

class FakeRequest extends EventEmitter {
  headers: Record<string, string> = {}
  body = ''
  ended = false
  aborted = false
  constructor(readonly options: RequestOptions) {
    super()
  }
  setHeader(name: string, value: string): void {
    this.headers[name] = value
  }
  write(chunk: string): void {
    this.body += chunk
  }
  end(): void {
    this.ended = true
  }
  abort(): void {
    this.aborted = true
  }
  respond(status: number, body = '', headers: Record<string, string | string[]> = {}): FakeResponse {
    const response = new FakeResponse(status, headers)
    this.emit('response', response as unknown as TransportResponse)
    if (body !== '') {
      response.emit('data', Buffer.from(body))
    }
    return response
  }
}

function factory(): { create: (o: RequestOptions) => TransportRequest; requests: FakeRequest[] } {
  const requests: FakeRequest[] = []
  return {
    requests,
    create: (options) => {
      const request = new FakeRequest(options)
      requests.push(request)
      return request as unknown as TransportRequest
    }
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('post', () => {
  it('按精确路径发 POST 信封，不设 Origin，并分类应答', async () => {
    const { create, requests } = factory()
    const pending = post(create, 'https://dsh.example.test/', 'state', { since: 3 })
    const request = requests[0] as FakeRequest
    expect(request.options).toEqual({ method: 'POST', url: 'https://dsh.example.test/api/bot' })
    expect(JSON.parse(request.body)).toEqual({ endpoint: 'state', payload: { since: 3 } })
    expect(Object.keys(request.headers).map((h) => h.toLowerCase())).not.toContain('origin')
    expect(request.ended).toBe(true)
    request.respond(200, '{"ok":true,"value":{"revision":3}}').emit('end')
    await expect(pending).resolves.toEqual({ ok: true, value: { revision: 3 } })
  })

  it('分块正文拼接后解码；405 带 Allow 头判路径缺陷', async () => {
    const { create, requests } = factory()
    const pending = post(create, 'https://dsh.example.test', 'hello', {})
    const response = (requests[0] as FakeRequest).respond(405, '', { Allow: ['GET', 'HEAD'] })
    response.emit('end')
    await expect(pending).resolves.toEqual({ ok: false, reason: 'path-defect' })

    const second = post(create, 'https://dsh.example.test', 'hello', {})
    const r2 = (requests[1] as FakeRequest).respond(200, '{"ok":tr')
    r2.emit('data', Buffer.from('ue,"value":1}'))
    r2.emit('end')
    await expect(second).resolves.toEqual({ ok: true, value: 1 })
  })

  it('网络错误、重定向、响应中断与超时都归 network', async () => {
    vi.useFakeTimers()
    const { create, requests } = factory()
    const e1 = post(create, 'https://dsh.example.test', 'hello', {})
    ;(requests[0] as FakeRequest).emit('error', new Error('net::ERR_CONNECTION_REFUSED https://dsh.example.test/?token=abc123'))
    await expect(e1).resolves.toEqual({ ok: false, reason: 'network' })

    const e2 = post(create, 'https://dsh.example.test', 'hello', {})
    ;(requests[1] as FakeRequest).emit('redirect', 302)
    await expect(e2).resolves.toEqual({ ok: false, reason: 'network' })
    expect((requests[1] as FakeRequest).aborted).toBe(true)

    const e3 = post(create, 'https://dsh.example.test', 'hello', {})
    ;(requests[2] as FakeRequest).respond(200).emit('aborted')
    await expect(e3).resolves.toEqual({ ok: false, reason: 'network' })

    const e4 = post(create, 'https://dsh.example.test', 'hello', {}, 50)
    await vi.advanceTimersByTimeAsync(50)
    await expect(e4).resolves.toEqual({ ok: false, reason: 'network' })
    expect((requests[3] as FakeRequest).aborted).toBe(true)

    const e5 = post(create, 'https://dsh.example.test', 'hello', {})
    ;(requests[4] as FakeRequest).respond(200).emit('error', new Error('x'))
    await expect(e5).resolves.toEqual({ ok: false, reason: 'network' })
  })

  it('请求工厂抛错（地址无效）归 network', async () => {
    await expect(post(() => { throw new Error('bad') }, 'https://dsh.example.test', 'hello', {})).resolves.toEqual({ ok: false, reason: 'network' })
    await expect(post(factory().create, 'not a url', 'hello', {})).resolves.toEqual({ ok: false, reason: 'network' })
  })
})

describe('openFeed', () => {
  it('GET feed 带 Last-Event-ID，200 后逐块交付文本，正常关流 clean 为 true', () => {
    const { create, requests } = factory()
    const events: string[] = []
    openFeed(create, 'https://dsh.example.test/base/', 'boot:7', {
      onResponse: (r) => events.push(`response:${r.ok ? 'ok' : r.reason}`),
      onChunk: (t) => events.push(`chunk:${t}`),
      onEnd: (clean) => events.push(`end:${String(clean)}`)
    })
    const request = requests[0] as FakeRequest
    expect(request.options).toEqual({ method: 'GET', url: 'https://dsh.example.test/base/api/bot/feed' })
    expect(request.headers['Last-Event-ID']).toBe('boot:7')
    const response = request.respond(200, 'id: boot:8\n')
    response.emit('end')
    response.emit('end')
    expect(events).toEqual(['response:ok', 'chunk:id: boot:8\n', 'end:true'])
  })

  it('多字节字符跨块不乱码；无游标时不发 Last-Event-ID', () => {
    const { create, requests } = factory()
    const chunks: string[] = []
    openFeed(create, 'https://dsh.example.test', null, { onResponse: () => {}, onChunk: (t) => chunks.push(t), onEnd: () => {} })
    const request = requests[0] as FakeRequest
    expect(request.headers['Last-Event-ID']).toBeUndefined()
    const bytes = Buffer.from('数据')
    const response = request.respond(200)
    response.emit('data', bytes.subarray(0, 2))
    response.emit('data', bytes.subarray(2))
    expect(chunks.join('')).toBe('数据')
  })

  it('非 200 按状态分类为失败；读异常与中断 clean 为 false；abort 后不再回调', () => {
    const { create, requests } = factory()
    const results: unknown[] = []
    const callbacks = {
      onResponse: (r: unknown) => results.push(r),
      onChunk: () => results.push('chunk'),
      onEnd: (clean: boolean) => results.push(`end:${String(clean)}`)
    }
    openFeed(create, 'https://dsh.example.test', null, callbacks)
    ;(requests[0] as FakeRequest).respond(401)
    expect(results).toEqual([{ ok: false, reason: 'auth-expired' }])

    openFeed(create, 'https://dsh.example.test', null, callbacks)
    ;(requests[1] as FakeRequest).emit('error', new Error('reset'))
    expect(results.at(-1)).toBe('end:false')

    openFeed(create, 'https://dsh.example.test', null, callbacks)
    ;(requests[2] as FakeRequest).respond(200).emit('aborted')
    expect(results.at(-1)).toBe('end:false')

    const handle = openFeed(create, 'https://dsh.example.test', null, callbacks)
    const before = results.length
    const response = (requests[3] as FakeRequest).respond(200)
    handle.abort()
    response.emit('data', Buffer.from('x'))
    response.emit('end')
    expect(results.length).toBe(before + 1)
    expect((requests[3] as FakeRequest).aborted).toBe(true)

    openFeed(create, 'https://dsh.example.test', null, callbacks)
    ;(requests[4] as FakeRequest).respond(200).emit('error', new Error('x'))
    expect(results.at(-1)).toBe('end:false')

    openFeed(create, 'https://dsh.example.test', null, callbacks)
    ;(requests[5] as FakeRequest).emit('redirect', 302)
    expect(results.at(-1)).toEqual({ ok: false, reason: 'network' })

    openFeed(create, 'https://dsh.example.test', null, callbacks)
    ;(requests[6] as FakeRequest).respond(200, '', {}).emit('end')
    expect(results.at(-1)).toBe('end:true')
  })

  it('200 以外的成功状态（如 204）也不算流建立', () => {
    const { create, requests } = factory()
    const results: unknown[] = []
    openFeed(create, 'https://dsh.example.test', null, { onResponse: (r) => results.push(r), onChunk: () => {}, onEnd: () => {} })
    ;(requests[0] as FakeRequest).respond(404)
    expect(results).toEqual([{ ok: false, reason: 'network' }])
  })

  it('流建立后长时间无字节按断线结束并中止请求；收到数据会重置计时', async () => {
    vi.useFakeTimers()
    const { create, requests } = factory()
    const events: string[] = []
    const handle = openFeed(
      create,
      'https://dsh.example.test',
      null,
      { onResponse: () => {}, onChunk: () => events.push('chunk'), onEnd: (clean) => events.push(`end:${String(clean)}`) },
      1_000
    )
    const response = (requests[0] as FakeRequest).respond(200)
    await vi.advanceTimersByTimeAsync(900)
    response.emit('data', Buffer.from(': keepalive\n'))
    await vi.advanceTimersByTimeAsync(900)
    expect(events).toEqual(['chunk'])
    await vi.advanceTimersByTimeAsync(100)
    expect(events).toEqual(['chunk', 'end:false'])
    expect((requests[0] as FakeRequest).aborted).toBe(true)
    handle.abort()

    // 正常结束与主动中止后不再触发空闲断线。
    const second = openFeed(create, 'https://dsh.example.test', null, { onResponse: () => {}, onChunk: () => {}, onEnd: (clean) => events.push(`end2:${String(clean)}`) }, 1_000)
    ;(requests[1] as FakeRequest).respond(200)
    second.abort()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(events).toEqual(['chunk', 'end:false'])
  })

  it('地址无效时异步报告网络失败', async () => {
    const results: unknown[] = []
    openFeed(factory().create, 'bad', null, { onResponse: (r) => results.push(r), onChunk: () => {}, onEnd: () => {} })
    await Promise.resolve()
    expect(results).toEqual([{ ok: false, reason: 'network' }])
  })
})

describe('exchangeToken', () => {
  it('跳转与 2xx 为成功，401 令牌失效，403 Host 被拒，其他与网络错误归 network', async () => {
    const { create, requests } = factory()
    const ok = exchangeToken(create, 'https://dsh.example.test/?token=abc123')
    expect((requests[0] as FakeRequest).options).toEqual({ method: 'GET', url: 'https://dsh.example.test/?token=abc123' })
    ;(requests[0] as FakeRequest).emit('redirect', 303)
    await expect(ok).resolves.toEqual({ ok: true })
    expect((requests[0] as FakeRequest).aborted).toBe(true)

    const cases: [number, unknown][] = [
      [200, { ok: true }],
      [401, { ok: false, reason: 'auth-expired' }],
      [403, { ok: false, reason: 'forbidden-host' }],
      [500, { ok: false, reason: 'network' }]
    ]
    for (const [status, expected] of cases) {
      const pending = exchangeToken(create, 'https://dsh.example.test/?token=abc123')
      ;(requests.at(-1) as FakeRequest).respond(status)
      await expect(pending).resolves.toEqual(expected)
    }
    const failed = exchangeToken(create, 'https://dsh.example.test/?token=abc123')
    ;(requests.at(-1) as FakeRequest).emit('error', new Error('x'))
    await expect(failed).resolves.toEqual({ ok: false, reason: 'network' })
    await expect(exchangeToken(() => { throw new Error('bad') }, 'x')).resolves.toEqual({ ok: false, reason: 'network' })
  })

  it('超时归 network', async () => {
    vi.useFakeTimers()
    const pending = exchangeToken(factory().create, 'https://dsh.example.test/?token=abc123', 10)
    await vi.advanceTimersByTimeAsync(10)
    await expect(pending).resolves.toEqual({ ok: false, reason: 'network' })
  })
})

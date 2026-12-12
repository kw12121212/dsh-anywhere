import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FAILURE_TEXT, apiURL, classifyResponse, envelope } from './api'

const fixture = (name: string): string => readFileSync(join(__dirname, '../../../testdata/dsbot', name), 'utf8')

describe('apiURL（exact-path-construction）', () => {
  it('根路径带尾斜杠时不产生双斜杠', () => {
    expect(apiURL('https://dsh.example.test:13080/', '/api/bot')).toBe('https://dsh.example.test:13080/api/bot')
  })

  it('保留基准路径前缀，丢弃查询与片段', () => {
    expect(apiURL('https://dsh.example.test/base/?lang=zh#top', '/api/bot/feed')).toBe('https://dsh.example.test/base/api/bot/feed')
    expect(apiURL('http://127.0.0.1:13080', '/api/bot')).toBe('http://127.0.0.1:13080/api/bot')
  })

  it('子路径必须以 /api/ 开头', () => {
    expect(() => apiURL('https://dsh.example.test/', 'api/bot')).toThrow()
  })
})

describe('envelope', () => {
  it('按 {endpoint, payload} 构造，payload 缺省为空对象', () => {
    expect(JSON.parse(envelope('state', { since: 3 }))).toEqual({ endpoint: 'state', payload: { since: 3 } })
    expect(JSON.parse(envelope('update-check', undefined))).toEqual({ endpoint: 'update-check', payload: {} })
  })
})

describe('classifyResponse', () => {
  it('200 ok 信封返回 value（真实夹具 update-check-047）', () => {
    const result = classifyResponse(200, undefined, fixture('update-check-047.json'))
    expect(result.ok).toBe(true)
  })

  it('401 判会话失效（正文为 dsh 固定文本）', () => {
    expect(classifyResponse(401, undefined, fixture('error-401-body.txt'))).toEqual({ ok: false, reason: 'auth-expired' })
  })

  it('403 判 Host 或 Origin 被拒', () => {
    expect(classifyResponse(403, undefined, '')).toEqual({ ok: false, reason: 'forbidden-host' })
  })

  it('405 加 Allow: GET, HEAD 识别为路径构造缺陷；其他 405 不是', () => {
    expect(classifyResponse(405, 'GET, HEAD', '')).toEqual({ ok: false, reason: 'path-defect' })
    expect(classifyResponse(405, 'HEAD,GET', '')).toEqual({ ok: false, reason: 'path-defect' })
    expect(classifyResponse(405, 'POST', '')).toEqual({ ok: false, reason: 'network' })
    expect(classifyResponse(405, undefined, '')).toEqual({ ok: false, reason: 'network' })
  })

  it('未知端点判此远端版本不支持，其他 bot 错误判拒绝', () => {
    expect(classifyResponse(200, undefined, fixture('error-unknown-endpoint.json'))).toEqual({
      ok: false,
      reason: 'unsupported',
      code: 'bot/not-found'
    })
    expect(classifyResponse(200, undefined, fixture('error-envelope.json'))).toEqual({ ok: false, reason: 'refused', code: 'bot/invalid' })
  })

  it('非 JSON、非对象、无 ok 无 error 与 5xx 判服务端异常，其他状态判网络', () => {
    expect(classifyResponse(200, undefined, '<html>')).toEqual({ ok: false, reason: 'server-error' })
    expect(classifyResponse(200, undefined, '[1]')).toEqual({ ok: false, reason: 'server-error' })
    expect(classifyResponse(200, undefined, '{"ok":false}')).toEqual({ ok: false, reason: 'server-error' })
    expect(classifyResponse(502, undefined, '')).toEqual({ ok: false, reason: 'server-error' })
    expect(classifyResponse(404, undefined, '')).toEqual({ ok: false, reason: 'network' })
  })

  it('ok 信封缺 value 时为 null；error 缺 code 归 bot/error', () => {
    expect(classifyResponse(200, undefined, '{"ok":true}')).toEqual({ ok: true, value: null })
    expect(classifyResponse(200, undefined, '{"ok":false,"error":{}}')).toEqual({ ok: false, reason: 'refused', code: 'bot/error' })
  })

  it('哨兵文本不含任何输入或地址', () => {
    for (const text of Object.values(FAILURE_TEXT)) {
      expect(text).not.toMatch(/token|http|abc123/)
    }
  })
})

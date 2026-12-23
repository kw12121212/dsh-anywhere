import { describe, expect, it } from 'vitest'
import type { FileFetchResult } from '../pixel-file'
import { askHome, pageRefusal, softenRefusal } from './refusal'

describe('家里的拒绝（problems-are-named）', () => {
  it('绑定后 401 与 403 按断线重试，其余与没有绑定时照旧', () => {
    expect(softenRefusal({ ok: false, reason: 'auth-expired' }, true)).toEqual({ ok: false, reason: 'network' })
    expect(softenRefusal({ ok: false, reason: 'forbidden-host' }, true)).toEqual({ ok: false, reason: 'network' })
    expect(softenRefusal({ ok: false, reason: 'server-error' }, true)).toEqual({ ok: false, reason: 'server-error' })
    expect(softenRefusal({ ok: false, reason: 'auth-expired' }, false)).toEqual({ ok: false, reason: 'auth-expired' })
    expect(softenRefusal({ ok: true, reason: 'auth-expired' }, true)).toEqual({ ok: true, reason: 'auth-expired' })
  })

  it('已向家里确认过之后：403 是 dsh 自己的拒绝，保留原因；401 仍按断线', () => {
    expect(softenRefusal({ ok: false, reason: 'forbidden-host' }, true, true)).toEqual({ ok: false, reason: 'forbidden-host' })
    expect(softenRefusal({ ok: false, code: '403' }, true, true)).toEqual({ ok: false, code: '403' })
    expect(softenRefusal({ ok: false, reason: 'auth-expired' }, true, true)).toEqual({ ok: false, reason: 'network' })
    expect(softenRefusal({ ok: false, code: '401' }, true, true)).toEqual({ ok: false, code: 'network' })
  })

  it('页面被转到网关登录页或被拒绝时识别出来', () => {
    const of = (path: string, statusCode: number, resourceType: string) => pageRefusal({ url: `https://home.test:13080${path}`, statusCode, resourceType })
    expect(of('/__gw/login?next=%2F', 200, 'mainFrame')).toBe('page')
    expect(of('/', 403, 'mainFrame')).toBe('page')
    expect(of('/api/bot', 401, 'xhr')).toBe('request')
    expect([of('/', 200, 'mainFrame'), of('/__gw/api/status', 200, 'xhr'), of('/x', 404, 'xhr'), of('/x', 500, 'mainFrame')]).toEqual([null, null, null, null])
  })

  describe('请求被拒绝时先向家里确认（askHome）', () => {
    const file: FileFetchResult = { ok: true, mime: 'image/png', bytes: new Uint8Array(), base64: '' }
    const code = (c: '401' | '403' | '404' | 'network'): FileFetchResult => ({ ok: false, code: c })
    // replies 依次作为答复；confirmed 是检查结果，null 表示没有绑定
    const run = async (replies: FileFetchResult[], confirmed: boolean | null) => {
      let sent = 0
      let checks = 0
      const check = async (): Promise<boolean> => {
        checks += 1
        return confirmed!
      }
      const result = await askHome(async () => replies[sent++]!, confirmed === null ? null : check)
      return { result, sent, checks }
    }

    it('取文件：确认后重发一次并得到文件', async () => {
      expect(await run([code('401'), file], true)).toEqual({ result: file, sent: 2, checks: 1 })
      expect(await run([code('403'), file], true)).toEqual({ result: file, sent: 2, checks: 1 })
    })

    it('取文件：确认之后仍是 403 就是 dsh 不允许；没有确认时按断线处理，不重发', async () => {
      expect(await run([code('403'), code('403')], true)).toEqual({ result: code('403'), sent: 2, checks: 1 })
      expect(await run([code('401'), code('401')], true)).toEqual({ result: code('network'), sent: 2, checks: 1 })
      expect(await run([code('403')], false)).toEqual({ result: code('network'), sent: 1, checks: 1 })
    })

    it('其他结果不检查；没有绑定时原样返回', async () => {
      expect(await run([code('404')], true)).toEqual({ result: code('404'), sent: 1, checks: 0 })
      expect(await run([file], true)).toEqual({ result: file, sent: 1, checks: 0 })
      expect(await run([code('401')], null)).toEqual({ result: code('401'), sent: 1, checks: 0 })
    })
  })
})

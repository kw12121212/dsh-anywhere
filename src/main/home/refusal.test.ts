import { describe, expect, it } from 'vitest'
import { pageRefusal, softenRefusal } from './refusal'

describe('家里的拒绝（problems-are-named）', () => {
  it('绑定后 401 与 403 按断线重试，其余与没有绑定时照旧', () => {
    expect(softenRefusal({ ok: false, reason: 'auth-expired' }, true)).toEqual({ ok: false, reason: 'network' })
    expect(softenRefusal({ ok: false, reason: 'forbidden-host' }, true)).toEqual({ ok: false, reason: 'network' })
    expect(softenRefusal({ ok: false, reason: 'server-error' }, true)).toEqual({ ok: false, reason: 'server-error' })
    expect(softenRefusal({ ok: false, reason: 'auth-expired' }, false)).toEqual({ ok: false, reason: 'auth-expired' })
    expect(softenRefusal({ ok: true, reason: 'auth-expired' }, true)).toEqual({ ok: true, reason: 'auth-expired' })
  })

  it('页面被转到网关登录页或被拒绝时识别出来', () => {
    const of = (path: string, statusCode: number, resourceType: string) => pageRefusal({ url: `https://home.test:13080${path}`, statusCode, resourceType })
    expect(of('/__gw/login?next=%2F', 200, 'mainFrame')).toBe('page')
    expect(of('/', 403, 'mainFrame')).toBe('page')
    expect(of('/api/bot', 401, 'xhr')).toBe('request')
    expect([of('/', 200, 'mainFrame'), of('/__gw/api/status', 200, 'xhr'), of('/x', 404, 'xhr'), of('/x', 500, 'mainFrame')]).toEqual([null, null, null, null])
  })
})

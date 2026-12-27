import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { classifyResponse } from './api'
import {
  BASELINE_DSH,
  BASELINE_DS_BOT,
  LEGACY_CAPABILITIES,
  capabilitiesFrom,
  hasCapability,
  shouldReread,
  versionHint,
  versionsFrom
} from './hello'

const fixture = (name: string) => classifyResponse(200, undefined, readFileSync(join(__dirname, '../../../testdata/dsbot', name), 'utf8'))

describe('capabilitiesFrom（hello-capabilities）', () => {
  it('握手成功：只认名单内能力', () => {
    const caps = capabilitiesFrom(fixture('hello.json'))
    expect(caps.mode).toBe('declared')
    expect(caps.boot).toBe('237ee0c9-8b6b-4495-b63d-95bd2c05da59')
    expect(hasCapability(caps, 'feed')).toBe(true)
    expect(hasCapability(caps, 'room-avatars')).toBe(false)
  })

  it('api 为 null 判不兼容，新能力不可用', () => {
    const caps = capabilitiesFrom(fixture('hello-api-unsupported.json'))
    expect(caps.mode).toBe('incompatible')
    expect(hasCapability(caps, 'feed')).toBe(false)
  })

  it('api 高于客户端版本判不兼容', () => {
    expect(capabilitiesFrom({ ok: true, value: { api: 2, capabilities: [] } }).mode).toBe('incompatible')
  })

  it('未知端点、读取失败或无 capabilities 数组按 LEGACY', () => {
    expect(capabilitiesFrom(fixture('error-unknown-endpoint.json'))).toEqual(LEGACY_CAPABILITIES)
    expect(capabilitiesFrom({ ok: false, reason: 'network' })).toEqual(LEGACY_CAPABILITIES)
    expect(capabilitiesFrom({ ok: true, value: { api: 1 } })).toEqual(LEGACY_CAPABILITIES)
    expect(capabilitiesFrom({ ok: true, value: [] })).toEqual(LEGACY_CAPABILITIES)
  })

  it('能力名单忽略非字符串项', () => {
    const caps = capabilitiesFrom({ ok: true, value: { api: 1, capabilities: ['state', 3, null] } })
    expect(caps.names).toEqual(['state'])
    expect(caps.boot).toBeNull()
  })
})

describe('shouldReread', () => {
  const declared = { mode: 'declared' as const, names: [], boot: 'b1' }
  it('boot 变化重读，同一 boot 不重读', () => {
    expect(shouldReread(declared, 'b2')).toBe(true)
    expect(shouldReread(declared, 'b1')).toBe(false)
  })
  it('feed hello 不带 boot：非 LEGACY 重读，LEGACY 不重读', () => {
    expect(shouldReread(declared, null)).toBe(true)
    expect(shouldReread(LEGACY_CAPABILITIES, null)).toBe(false)
  })
})

describe('versionsFrom 与 versionHint（version-baseline-and-degrade）', () => {
  const declared = capabilitiesFrom(fixture('hello.json'))

  it('0.4.15 与 dsh 0.4.0-rc.1 与基准一致不提示；上一基准 0.4.14 与更早的 0.4.12/0.4.7 提示', () => {
    const remote = versionsFrom(fixture('update-check-0415.json'))
    expect(remote).toEqual({ dsBot: BASELINE_DS_BOT, dsh: BASELINE_DSH })
    expect(versionHint(remote, declared)).toBeNull()
    const previous0414 = versionsFrom(fixture('update-check-0414.json'))
    expect(previous0414).toEqual({ dsBot: '0.4.14', dsh: '0.3.0-rc.1' })
    expect(versionHint(previous0414, declared)).toEqual(previous0414)
    const previous0412 = versionsFrom(fixture('update-check-0412.json'))
    expect(previous0412).toEqual({ dsBot: '0.4.12', dsh: '0.3.0-rc.1' })
    expect(versionHint(previous0412, declared)).toEqual(previous0412)
    const previous047 = versionsFrom(fixture('update-check-047.json'))
    expect(previous047).toEqual({ dsBot: '0.4.7', dsh: '0.2.2-rc.3' })
    expect(versionHint(previous047, declared)).toEqual(previous047)
  })

  // 单侧偏离：上一基准 0412 的 dsh 与基准相同、仅 DS-Bot 不同；下面两条构造纯单侧偏离，
  // 让「只比一侧」或 || 写成 && 的写法有牙（变异演练 m3）。
  it('仅 dsh 与基准不一致时也提示（DS-Bot 与基准相同）', () => {
    const onlyDsh = { dsBot: BASELINE_DS_BOT, dsh: '0.0.0' }
    expect(versionHint(onlyDsh, declared)).toEqual(onlyDsh)
  })

  it('仅 DS-Bot 与基准不一致时也提示（dsh 与基准相同）', () => {
    const onlyDsBot = { dsBot: '0.0.0', dsh: BASELINE_DSH }
    expect(versionHint(onlyDsBot, declared)).toEqual(onlyDsBot)
  })

  it('版本与基准不一致时提示远端版本', () => {
    const remote = versionsFrom(fixture('update-check-043.json'))
    expect(remote?.dsBot).toBe('0.4.3')
    expect(versionHint(remote, declared)).toEqual(remote)
  })

  it('读不到版本：握手正常不提示，握手不兼容时以 ? 提示', () => {
    expect(versionsFrom(fixture('error-unknown-endpoint.json'))).toBeNull()
    expect(versionHint(null, declared)).toBeNull()
    expect(versionHint(null, { mode: 'incompatible', names: [], boot: null })).toEqual({ dsBot: '?', dsh: '?' })
    expect(versionHint({ dsBot: '0.4.7', dsh: null }, declared)).toBeNull()
  })

  it('缺 dsh 段时 dsh 为 null', () => {
    expect(versionsFrom({ ok: true, value: { current: '0.4.7' } })).toEqual({ dsBot: '0.4.7', dsh: null })
    expect(versionsFrom({ ok: true, value: 'x' })).toBeNull()
  })
})

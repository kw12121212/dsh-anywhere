import { describe, expect, it } from 'vitest'
import {
  DeviceCodeClipboard,
  TIME_ZONE_MAX,
  buildUsagePayload,
  computeUsageMetrics,
  formatIntegrationLogSummary,
  isExternalSecretReadOnly,
  requireIntegrationConfirm,
  safeCount,
  type ClipboardAdapter
} from './settings-integrations'

describe('settings-integrations', () => {
  it('用量请求携带本机时区并截断到 64 字符，指标计算按规则处理异常数值', () => {
    const p1 = buildUsagePayload('Asia/Shanghai')
    expect(p1).toEqual({ timeZone: 'Asia/Shanghai' })
    const p2 = buildUsagePayload('X'.repeat(80), 'b1')
    expect(p2.botId).toBe('b1')
    expect(p2.timeZone.length).toBe(TIME_ZONE_MAX)
    expect(buildUsagePayload().timeZone.length).toBeGreaterThan(0)

    expect(safeCount(-1)).toBe(0)
    expect(safeCount(1.5)).toBe(0)
    expect(safeCount(null)).toBe(0)
    expect(safeCount(10)).toBe(10)

    const metrics = computeUsageMetrics({
      input: 100,
      cacheRead: 300,
      cacheWrite: 100,
      output: 50,
      calls: 2
    })
    expect(metrics.totalTokens).toBe(550)
    expect(metrics.shownInput).toBe(200)
    expect(metrics.cacheHitRate).toBeCloseTo(0.6)
    expect(
      computeUsageMetrics({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0, calls: 0 }).cacheHitRate
    ).toBe(0)
  })

  it('0.4.3 external 密钥只读判定与删除二次确认', () => {
    expect(isExternalSecretReadOnly({ name: 'EXT', kind: 'external', externalStatus: 'error' })).toBe(true)
    expect(isExternalSecretReadOnly({ name: 'STORED', kind: 'stored' })).toBe(false)
    expect(requireIntegrationConfirm(false)).toEqual({ ok: false, reason: 'confirm-required' })
    expect(requireIntegrationConfirm(true)).toEqual({ ok: true })
  })

  it('设备码剪贴板完成后自动清理，且不误清用户后续复制的文本', () => {
    let buf = ''
    const clip: ClipboardAdapter = {
      readText: () => buf,
      writeText: (t) => {
        buf = t
      }
    }
    const mgr = new DeviceCodeClipboard()
    expect(mgr.clearIfUnchanged(clip)).toBe(false)

    mgr.copy(clip, 'ABCD-1234')
    expect(buf).toBe('ABCD-1234')
    expect(mgr.clearIfUnchanged(clip)).toBe(true)
    expect(buf).toBe('')

    mgr.copy(clip, 'WXYZ-9999')
    buf = 'user-other-text'
    expect(mgr.clearIfUnchanged(clip)).toBe(false)
    expect(buf).toBe('user-other-text')
  })

  it('脱敏日志摘要绝不含凭据原文', () => {
    const line = formatIntegrationLogSummary('secret', 'add', true)
    expect(line).toBe('integration:secret:add ok=true')
    expect(line).not.toContain('ghp_secret_token')
  })
})

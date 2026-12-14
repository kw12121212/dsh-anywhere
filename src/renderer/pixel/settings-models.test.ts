import { describe, expect, it } from 'vitest'
import {
  aggregateCapabilityState,
  formatProviderLogSummary,
  isLocalAgentRoute,
  requireDeleteConfirm,
  shouldFallbackToLegacyModelsSave,
  validateApiKey,
  validateCapabilityName
} from './settings-models'

describe('settings-models: 服务商与能力库', () => {
  it('校验 API key：拒绝空串、NAME=value、引号、非可见 ASCII', () => {
    expect(validateApiKey('   ')).toEqual({ ok: false, reason: 'empty' })
    expect(validateApiKey('OPENAI_API_KEY=sk-123')).toEqual({ ok: false, reason: 'env-assignment' })
    expect(validateApiKey('"sk-123"')).toEqual({ ok: false, reason: 'quotes' })
    expect(validateApiKey('sk-中文')).toEqual({ ok: false, reason: 'non-ascii' })
    expect(validateApiKey('  sk-live-abc123  ')).toEqual({ ok: true, value: 'sk-live-abc123' })
  })

  it('0.4.3 保存链路回退判定：仅 bot/not-found + Unknown endpoint 回退', () => {
    expect(
      shouldFallbackToLegacyModelsSave({
        code: 'bot/not-found',
        message: 'Unknown endpoint provider-detail'
      })
    ).toBe(true)
    expect(
      shouldFallbackToLegacyModelsSave({ code: 'bot/not-found', message: 'Unknown provider' })
    ).toBe(false)
    expect(
      shouldFallbackToLegacyModelsSave({ code: 'bot/stale', message: 'Unknown endpoint' })
    ).toBe(false)
  })

  it('本地路由判定覆盖 local-acp-*、已知 CLI 与 0.4.3 配置档路由', () => {
    expect(isLocalAgentRoute('local-acp-mytool/default')).toBe(true)
    expect(isLocalAgentRoute('local-acp-')).toBe(false)
    expect(isLocalAgentRoute('local-claude-code/sonnet')).toBe(true)
    expect(isLocalAgentRoute('local-codex-cli@work_1/o3')).toBe(true)
    expect(isLocalAgentRoute('deepseek/v4')).toBe(false)
  })

  it('校验能力名称并按严重程度合成状态', () => {
    expect(validateCapabilityName('a'.repeat(33))).toEqual({ ok: false, reason: 'too-long' })
    expect(validateCapabilityName('Bad_Name')).toEqual({ ok: false, reason: 'invalid' })
    expect(validateCapabilityName('github')).toEqual({ ok: false, reason: 'reserved' })
    expect(validateCapabilityName('my-mcp-1')).toEqual({ ok: true, name: 'my-mcp-1' })

    expect(aggregateCapabilityState([])).toBe('ready')
    expect(aggregateCapabilityState(['ready', 'connecting'])).toBe('connecting')
    expect(aggregateCapabilityState(['ready', 'needs-approval', 'connecting'])).toBe('needs-approval')
    expect(aggregateCapabilityState(['needs-approval', 'error', 'ready'])).toBe('error')
  })

  it('删除二次确认与日志脱敏（不含 API key 与密钥引用原文）', () => {
    expect(requireDeleteConfirm(false)).toEqual({ ok: false, reason: 'confirm-required' })
    expect(requireDeleteConfirm(true)).toEqual({ ok: true })

    const secretKey = 'sk-super-secret-99999'
    const line = formatProviderLogSummary('key-set', 'openai', true)
    expect(line).toBe('settings:key-set target=openai ok=true')
    expect(line).not.toContain(secretKey)
  })
})

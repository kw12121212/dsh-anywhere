import { describe, expect, it } from 'vitest'
import {
  MEMORY_ASK_MAX,
  MEMORY_ENTRY_MAX,
  buildMemoryForgetPayload,
  buildMemoryLayerPayload,
  buildMemoryMovePayload,
  buildMemoryTidyUndoPayload,
  formatMemoryLogSummary,
  validateMemoryAsk,
  validateMemoryText,
  type MemoryEntryRef
} from './manage-memory'

const OWN_ENTRY: MemoryEntryRef = { scope: 'own', topic: null, text: '用户偏好深色主题' }
const TEAM_ENTRY: MemoryEntryRef = { scope: 'team', topic: 'ops', text: '敏感部署口令-SECRET-12345' }

describe('manage-memory', () => {
  it('校验条目与提问文本长度上限', () => {
    expect(validateMemoryText('   ')).toEqual({ ok: false, reason: 'empty' })
    expect(validateMemoryText('a'.repeat(MEMORY_ENTRY_MAX + 1))).toEqual({
      ok: false,
      reason: 'too-long'
    })
    expect(validateMemoryText('  合法条目  ')).toEqual({ ok: true, text: '合法条目' })
    expect(validateMemoryAsk('a'.repeat(MEMORY_ASK_MAX + 1))).toEqual({
      ok: false,
      reason: 'too-long'
    })
    expect(validateMemoryAsk(' 提问 ')).toEqual({ ok: true, text: '提问' })
  })

  it('遗忘操作强制二次确认', () => {
    expect(buildMemoryForgetPayload({ botId: 'b1' }, OWN_ENTRY, false)).toEqual({
      ok: false,
      reason: 'confirm-required'
    })
    expect(buildMemoryForgetPayload({ botId: 'b1' }, OWN_ENTRY, true)).toEqual({
      ok: true,
      payload: { botId: 'b1', scope: 'own', topic: null, text: '用户偏好深色主题' }
    })
  })

  it('memory-layer 仅允许团队条目', () => {
    expect(buildMemoryLayerPayload({ botId: 'b1' }, OWN_ENTRY, true)).toEqual({
      ok: false,
      reason: 'team-only'
    })
    expect(buildMemoryLayerPayload({ roomId: 'r1' }, TEAM_ENTRY, true)).toEqual({
      ok: true,
      payload: { roomId: 'r1', topic: 'ops', text: TEAM_ENTRY.text, always: true }
    })
  })

  it('memory-move 校验目标非空并构造 tidy-undo 载荷', () => {
    expect(buildMemoryMovePayload({ botId: 'b1' }, OWN_ENTRY, '  ')).toEqual({
      ok: false,
      reason: 'empty-destination'
    })
    expect(buildMemoryMovePayload({ botId: 'b1' }, OWN_ENTRY, ' team ')).toEqual({
      ok: true,
      payload: { botId: 'b1', scope: 'own', topic: null, text: OWN_ENTRY.text, to: 'team' }
    })
    expect(buildMemoryTidyUndoPayload({ botId: 'b1' }, 'own', 'batch-1')).toEqual({
      botId: 'b1',
      scope: 'own',
      batch: 'batch-1'
    })
  })

  it('日志摘要绝不包含任何记忆正文或敏感内容', () => {
    const line = formatMemoryLogSummary('view', { botId: 'b1' }, { scope: 'team', count: 12, ok: true })
    expect(line).toBe('memory:view panel=bot ok=true scope=team count=12')
    expect(line).not.toContain('SECRET-12345')
    expect(line).not.toContain(TEAM_ENTRY.text)

    const errLine = formatMemoryLogSummary('forget', { roomId: 'r1' }, { ok: false, code: 'bot/refused' })
    expect(errLine).toBe('memory:forget panel=room ok=false code=bot/refused')
  })
})

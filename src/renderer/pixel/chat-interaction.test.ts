import { describe, expect, it } from 'vitest'
import {
  buildQuoteBlock,
  canSteerWhenBusy,
  decodeImageLimits,
  filterMentionCandidates,
  splitMentionSegments,
  validateAttachments
} from './chat-interaction'

describe('聊天交互纯逻辑（electron-office-chat-interaction）', () => {
  it('按实际下发 mentionRefs 切分高亮，vault 脱敏缺失或越界时安全退回纯文本', () => {
    expect(splitMentionSegments('hi @BotA ok', [{ start: 3, end: 8, botId: 'b1' }])).toEqual([
      { text: 'hi ', mention: false },
      { text: '@BotA', mention: true, botId: 'b1' },
      { text: ' ok', mention: false }
    ])
    expect(splitMentionSegments('[secret]', undefined)).toEqual([{ text: '[secret]', mention: false }])
    expect(splitMentionSegments('short', [{ start: 0, end: 99 }])).toEqual([{ text: 'short', mention: false }])
  })

  it('@候选过滤、引用块构造与忙碌插话门控', () => {
    const members = [
      { id: 'b1', name: 'Chief' },
      { id: 'b2', name: 'Architect' }
    ]
    // @ch 同时命中 Chief 与 Architect；@arc 只命中 Architect（大小写不敏感）
    expect(filterMentionCandidates(members, 'ping @ch').map((m) => m.id)).toEqual(['b1', 'b2'])
    expect(filterMentionCandidates(members, 'ping @ARC').map((m) => m.id)).toEqual(['b2'])
    expect(filterMentionCandidates(members, 'no mention')).toEqual([])
    expect(buildQuoteBlock('Room A', 'line1\nline2')).toContain('> [Room A]\n> line1\n> line2')
    expect(canSteerWhenBusy({ work: { bots: {} } })).toBe(false)
    expect(canSteerWhenBusy({ work: { bots: { other: { status: 'working' } } } }, 'idle-bot')).toBe(false)
    expect(canSteerWhenBusy({ work: { bots: { 'busy-bot': { status: 'working' } } } }, 'busy-bot')).toBe(true)
    expect(canSteerWhenBusy({ work: { steered: { 'busy-bot': true } } }, 'busy-bot')).toBe(true)
    expect(canSteerWhenBusy({})).toBe(false)
  })

  it('state.imageLimits 缺失时隐藏附件入口，存在时校验数量与大小上限', () => {
    expect(decodeImageLimits({})).toBeNull()
    expect(validateAttachments(null, [{ name: 'a.png', kind: 'image', bytes: 10 }])).toEqual({
      ok: false,
      reason: 'attachments-unsupported'
    })
    const limits = decodeImageLimits({
      imageLimits: { maxBytes: 100, maxFileBytes: 200, maxImagesPerMessage: 2, maxMessageImageBytes: 150 }
    })
    expect(validateAttachments(limits, [{ name: 'a.png', kind: 'image', bytes: 80 }])).toEqual({ ok: true })
    expect(validateAttachments(limits, [{ name: 'a.png', kind: 'image', bytes: 120 }])).toEqual({
      ok: false,
      reason: 'image-too-large'
    })
    expect(
      validateAttachments(limits, [
        { name: '1.png', kind: 'image', bytes: 80 },
        { name: '2.png', kind: 'image', bytes: 80 }
      ])
    ).toEqual({ ok: false, reason: 'total-images-too-large' })
    expect(validateAttachments(limits, [{ name: 'doc.pdf', kind: 'file', bytes: 250 }])).toEqual({
      ok: false,
      reason: 'file-too-large'
    })
  })
})

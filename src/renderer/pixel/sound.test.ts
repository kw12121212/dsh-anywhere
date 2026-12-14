import { describe, expect, it, vi } from 'vitest'
import { createSoundPlayer, SOUND_PATTERNS, soundEventForNotice, type ToneNote } from './sound'

describe('8-bit 合成音效引擎（electron-office-polish）', () => {
  it('静音或窗口隐藏时绝不播放音效，正常可见且未静音时按事件输出音序', () => {
    let hidden = false
    const played: (readonly ToneNote[])[] = []
    const player = createSoundPlayer({
      isHidden: () => hidden,
      playNotes: vi.fn((notes) => played.push(notes))
    })

    expect(player.play('done')).toBe(true)
    expect(played).toEqual([SOUND_PATTERNS.done])

    player.setMuted(true)
    expect(player.isMuted()).toBe(true)
    expect(player.play('notice')).toBe(false)

    player.setMuted(false)
    hidden = true
    expect(player.play('approval')).toBe(false)
    expect(played).toHaveLength(1)

    // 取消隐藏后，审批到达/完成/错误均触发对应音序
    hidden = false
    expect(player.play('approval')).toBe(true)
    expect(player.play('error')).toBe(true)
    expect(played).toEqual([SOUND_PATTERNS.done, SOUND_PATTERNS.approval, SOUND_PATTERNS.error])
  })

  // 静音后 host 一次都不被调用（createSoundPlayer 不调用 host）
  it('静音时任何事件都不调用 host；取消静音后恢复', () => {
    const playNotes = vi.fn()
    const player = createSoundPlayer({ isHidden: () => false, playNotes })
    player.setMuted(true)
    for (const event of ['notice', 'approval', 'done', 'error', 'click'] as const) {
      expect(player.play(event)).toBe(false)
    }
    expect(playNotes).not.toHaveBeenCalled()
    player.setMuted(false)
    expect(player.play('notice')).toBe(true)
    expect(playNotes).toHaveBeenCalledTimes(1)
  })
})

describe('提醒 kind → 音效事件（electron-office-chat-ops-wiring 四类事件）', () => {
  it('消息到达→notice，待你决定→approval，完成→done，异常→error，未登记的 kind 不发声', () => {
    expect(soundEventForNotice('message')).toBe('notice')
    expect(soundEventForNotice('group')).toBe('notice')
    for (const kind of ['question', 'approval', 'secret', 'connector', 'handoff', 'learning', 'mail', 'computer', 'goal', 'paused']) {
      expect(soundEventForNotice(kind), kind).toBe('approval')
    }
    expect(soundEventForNotice('view')).toBe('approval')
    expect(soundEventForNotice('done')).toBe('done')
    expect(soundEventForNotice('blocked')).toBe('error')
    expect(soundEventForNotice('alert')).toBe('error')
    expect(soundEventForNotice('unknown-kind')).toBeNull()
    expect(soundEventForNotice('')).toBeNull()
  })
})

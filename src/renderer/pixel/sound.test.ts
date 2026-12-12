import { describe, expect, it, vi } from 'vitest'
import { createSoundPlayer, SOUND_PATTERNS, type ToneNote } from './sound'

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
  })
})

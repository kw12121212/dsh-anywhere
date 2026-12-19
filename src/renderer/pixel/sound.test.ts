import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  browserSoundHost,
  clampSoundVolume,
  createSoundPlayer,
  SOUND_PATTERNS,
  soundEventForNotice,
  type SoundEvent,
  type ToneNote
} from './sound'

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

// 单例 AudioContext、音量与八类事件（electron-office-sound-engine，规格 pixel-office-sound-engine）
interface StubNote {
  freq: number
  gain: number
  type: string
  start: number
  stop: number
}

/** AudioContext 计数替身：记录构造次数与每个音符的波形、频率、增益与起止时间；fail=true 时构造抛错。 */
function installAudioStub(fail = false): { constructed: () => number; notes: () => StubNote[] } {
  let constructed = 0
  const notes: StubNote[] = []
  class FakeAudioContext {
    currentTime = 1.5
    destination = {}
    constructor() {
      constructed += 1
      if (fail) throw new Error('AudioContext unavailable')
    }
    createGain(): { gain: { value: number }; connect: () => void } {
      return { gain: { value: 0 }, connect: () => {} }
    }
    createOscillator(): {
      type: string
      frequency: { value: number }
      connect: (node: { gain: { value: number } }) => void
      start: (at: number) => void
      stop: (at: number) => void
    } {
      let gainNode: { gain: { value: number } } | null = null
      let started: StubNote | null = null
      const osc = {
        type: 'sine',
        frequency: { value: 0 },
        connect: (node: { gain: { value: number } }) => {
          gainNode = node
        },
        start: (at: number) => {
          started = { freq: osc.frequency.value, gain: gainNode?.gain.value ?? Number.NaN, type: osc.type, start: at, stop: Number.NaN }
          notes.push(started)
        },
        stop: (at: number) => {
          if (started !== null) started.stop = at
        }
      }
      return osc
    }
  }
  Object.defineProperty(globalThis, 'AudioContext', { value: FakeAudioContext, configurable: true, writable: true })
  return { constructed: () => constructed, notes: () => notes }
}

const originalAudio = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext')
afterEach(() => {
  if (originalAudio === undefined) delete (globalThis as { AudioContext?: unknown }).AudioContext
  else Object.defineProperty(globalThis, 'AudioContext', originalAudio)
})

describe('单例 AudioContext、音量与八类事件（electron-office-sound-engine）', () => {
  it('同一宿主只构造一次 AudioContext，多次事件复用同一个上下文', () => {
    const stub = installAudioStub()
    const host = browserSoundHost()
    host.playNotes(SOUND_PATTERNS.click, 70)
    host.playNotes(SOUND_PATTERNS.enter, 50)
    host.playNotes(SOUND_PATTERNS.step, 70)
    expect(stub.constructed()).toBe(1)
    expect(stub.notes().map((note) => note.freq)).toEqual([880, 392, 523, 160])
  })

  it('音量增益按 0.04×音量/100 生效：方波、频率与起止时间随音序顺排；音量 0 不调用宿主，setVolume 钳制为 0–100 整数', () => {
    const stub = installAudioStub()
    const host = browserSoundHost()
    host.playNotes(SOUND_PATTERNS.done, 100)
    host.playNotes(SOUND_PATTERNS.done, 50)
    const notes = stub.notes()
    expect(stub.constructed()).toBe(1)
    expect(notes.map((note) => note.gain)).toEqual([0.04, 0.04, 0.04, 0.02, 0.02, 0.02])
    expect(notes.map((note) => note.type)).toEqual(Array.from({ length: 6 }, () => 'square'))
    expect(notes.slice(0, 3).map((note) => note.freq)).toEqual([523, 659, 784])
    // 从 currentTime=1.5 起按音序时长顺排：50ms、50ms、90ms
    const span = (note: StubNote): number => note.stop - note.start
    notes.slice(0, 3).forEach((note, i) => expect(span(note), `note ${i}`).toBeCloseTo([0.05, 0.05, 0.09][i], 9))
    expect(notes[0].start).toBe(1.5)
    expect(notes[1].start).toBeCloseTo(1.55, 9)
    // 播放器：音量 0 返回 false 且不调用宿主；音量原样传给宿主
    const playNotes = vi.fn()
    const player = createSoundPlayer({ isHidden: () => false, playNotes }, false, 0)
    expect(player.getVolume()).toBe(0)
    expect(player.play('step')).toBe(false)
    expect(playNotes).not.toHaveBeenCalled()
    player.setVolume(35)
    expect(player.getVolume()).toBe(35)
    expect(player.play('step')).toBe(true)
    expect(playNotes).toHaveBeenCalledWith(SOUND_PATTERNS.step, 35)
    player.setVolume(150)
    expect(player.getVolume()).toBe(100)
    player.setVolume(-5)
    expect(player.getVolume()).toBe(0)
    player.setVolume(33.6)
    expect(player.getVolume()).toBe(34)
    expect(clampSoundVolume(Number.NaN)).toBe(70)
    expect(createSoundPlayer({ isHidden: () => false, playNotes }).getVolume()).toBe(70)
  })

  it('静音或窗口隐藏时八类事件都不调用宿主，取消后恢复并把当前音量传给宿主', () => {
    let hidden = false
    const calls: [readonly ToneNote[], number][] = []
    const player = createSoundPlayer({ isHidden: () => hidden, playNotes: (notes, volume) => calls.push([notes, volume]) }, true, 30)
    expect(player.isMuted()).toBe(true)
    for (const event of Object.keys(SOUND_PATTERNS) as SoundEvent[]) expect(player.play(event), event).toBe(false)
    player.setMuted(false)
    hidden = true
    expect(player.play('enter')).toBe(false)
    expect(calls).toHaveLength(0)
    hidden = false
    expect(player.play('enter')).toBe(true)
    expect(player.play('hover')).toBe(true)
    expect(calls).toEqual([
      [SOUND_PATTERNS.enter, 30],
      [SOUND_PATTERNS.hover, 30]
    ])
  })

  // 【适配理由：pixel-town-harvest 新增 harvest（农场收获）事件——固定 3 音、与既有 8 事件可区分；既有 8 类音序原样不变】
  it('九类事件音序齐全：既有五种（notice/done/approval/error/click）频率与时长不变，脚步/进入房间/悬停/收获互不相同', () => {
    expect(Object.keys(SOUND_PATTERNS).sort()).toEqual(['approval', 'click', 'done', 'enter', 'error', 'harvest', 'hover', 'notice', 'step'])
    // 既有五种音序（electron-office-polish）原样保留
    expect(SOUND_PATTERNS.notice).toEqual([
      { freq: 523, durationMs: 60 },
      { freq: 659, durationMs: 80 }
    ])
    expect(SOUND_PATTERNS.done).toEqual([
      { freq: 523, durationMs: 50 },
      { freq: 659, durationMs: 50 },
      { freq: 784, durationMs: 90 }
    ])
    expect(SOUND_PATTERNS.approval).toEqual([
      { freq: 440, durationMs: 70 },
      { freq: 587, durationMs: 90 }
    ])
    expect(SOUND_PATTERNS.error).toEqual([
      { freq: 220, durationMs: 90 },
      { freq: 185, durationMs: 120 }
    ])
    expect(SOUND_PATTERNS.click).toEqual([{ freq: 880, durationMs: 25 }])
    // 收获（pixel-town-harvest）：固定 3 音，频率与时长都不与其它事件相同
    expect(SOUND_PATTERNS.harvest).toEqual([
      { freq: 659, durationMs: 55 },
      { freq: 880, durationMs: 55 },
      { freq: 1175, durationMs: 100 }
    ])
    expect(SOUND_PATTERNS.harvest).not.toEqual(SOUND_PATTERNS.done)
    expect(JSON.stringify(SOUND_PATTERNS.harvest)).not.toBe(JSON.stringify(SOUND_PATTERNS.enter))
    // 新增三段：短促低频脚步、上行进入房间、高频轻悬停
    expect(SOUND_PATTERNS.step).toEqual([{ freq: 160, durationMs: 40 }])
    expect(SOUND_PATTERNS.enter).toEqual([
      { freq: 392, durationMs: 50 },
      { freq: 523, durationMs: 70 }
    ])
    expect(SOUND_PATTERNS.hover).toEqual([{ freq: 1175, durationMs: 18 }])
    const distinct = [SOUND_PATTERNS.step, SOUND_PATTERNS.enter, SOUND_PATTERNS.hover, SOUND_PATTERNS.click, SOUND_PATTERNS.notice]
    for (let i = 0; i < distinct.length; i++) {
      for (let j = i + 1; j < distinct.length; j++) {
        expect(JSON.stringify(distinct[i]), `${i} vs ${j}`).not.toBe(JSON.stringify(distinct[j]))
      }
    }
  })

  it('没有 AudioContext 或构造抛错时静默降级不抛出；构造器可用后恢复发声', () => {
    delete (globalThis as { AudioContext?: unknown }).AudioContext
    const bare = browserSoundHost()
    expect(() => bare.playNotes(SOUND_PATTERNS.click, 70)).not.toThrow()
    expect(() => bare.playNotes(SOUND_PATTERNS.done, 70)).not.toThrow()

    const failing = installAudioStub(true)
    const host = browserSoundHost()
    expect(() => host.playNotes(SOUND_PATTERNS.done, 70)).not.toThrow()
    expect(failing.constructed()).toBe(1)
    expect(failing.notes()).toHaveLength(0)

    // 同一个宿主在下一次播放时重新尝试构造：可用了就发声
    const working = installAudioStub()
    host.playNotes(SOUND_PATTERNS.click, 70)
    expect(working.constructed()).toBe(1)
    expect(working.notes().map((note) => note.freq)).toEqual([880])
    host.playNotes(SOUND_PATTERNS.click, 70)
    expect(working.constructed()).toBe(1)
  })
})

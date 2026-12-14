/**
 * Electron 像素版 8-bit 代码合成音效引擎（electron-office-polish）：
 * - 纯 Web Audio 方波合成，不入库任何音频文件
 * - 静音开关（muted）与窗口隐藏（hidden）时绝不发声
 */

export type SoundEvent = 'notice' | 'done' | 'approval' | 'error' | 'click'

export interface ToneNote {
  readonly freq: number
  readonly durationMs: number
}

/** 事件到 8-bit 音序的确定性映射。 */
export const SOUND_PATTERNS: Readonly<Record<SoundEvent, readonly ToneNote[]>> = {
  notice: [
    { freq: 523, durationMs: 60 },
    { freq: 659, durationMs: 80 }
  ],
  done: [
    { freq: 523, durationMs: 50 },
    { freq: 659, durationMs: 50 },
    { freq: 784, durationMs: 90 }
  ],
  approval: [
    { freq: 440, durationMs: 70 },
    { freq: 587, durationMs: 90 }
  ],
  error: [
    { freq: 220, durationMs: 90 },
    { freq: 185, durationMs: 120 }
  ],
  click: [{ freq: 880, durationMs: 25 }]
}

export interface SoundHost {
  isHidden(): boolean
  playNotes(notes: readonly ToneNote[]): void
}

export interface SoundPlayer {
  isMuted(): boolean
  setMuted(muted: boolean): void
  play(event: SoundEvent): boolean
}

export function createSoundPlayer(host: SoundHost, initialMuted = false): SoundPlayer {
  let muted = initialMuted
  return {
    isMuted: () => muted,
    setMuted: (next: boolean) => {
      muted = next
    },
    play(event: SoundEvent): boolean {
      if (muted || host.isHidden()) return false
      host.playNotes(SOUND_PATTERNS[event])
      return true
    }
  }
}

/** 需要用户决定或处理的提醒 kind（inbox-and-notices-043 的 16 种提醒之列）。 */
const DECISION_NOTICE_KINDS: ReadonlySet<string> = new Set(['question', 'view', 'approval', 'secret', 'connector', 'handoff', 'learning', 'mail', 'computer', 'goal', 'paused'])

/**
 * 应用内提醒 kind → 音效事件（electron-office-chat-ops-wiring 的四类事件）：
 * 消息到达（message/group）→ notice；待你决定（question/approval/secret/…）→ approval；
 * 完成（done）→ done；异常（blocked/alert）→ error。未登记的 kind 不发声。
 */
export function soundEventForNotice(kind: string): SoundEvent | null {
  if (kind === 'message' || kind === 'group') return 'notice'
  if (kind === 'done') return 'done'
  if (kind === 'blocked' || kind === 'alert') return 'error'
  if (DECISION_NOTICE_KINDS.has(kind)) return 'approval'
  return null
}

/** 浏览器侧 Web Audio 方波合成宿主（无 AudioContext 时静默降级）。 */
export function browserSoundHost(): SoundHost {
  return {
    isHidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
    playNotes(notes: readonly ToneNote[]): void {
      const Ctor = (globalThis as { AudioContext?: new () => AudioContext }).AudioContext
      if (typeof Ctor !== 'function') return
      const ctx = new Ctor()
      let at = ctx.currentTime
      for (const note of notes) {
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.type = 'square'
        osc.frequency.value = note.freq
        gain.gain.value = 0.04
        osc.connect(gain)
        gain.connect(ctx.destination)
        osc.start(at)
        const sec = note.durationMs / 1000
        osc.stop(at + sec)
        at += sec
      }
    }
  }
}

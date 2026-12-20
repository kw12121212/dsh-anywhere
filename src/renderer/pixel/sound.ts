/**
 * Electron 像素版 8-bit 代码合成音效引擎（electron-office-polish → electron-office-sound-engine）：
 * - 纯 Web Audio 方波合成，不入库任何音频文件
 * - 九类事件与提醒 kind 的映射登记在规格 pixel-office-sound-engine 与设计文档 §9（harvest 由 pixel-town-harvest 追加）
 * - 同一页面生命周期只创建一个 AudioContext 并复用；静音、音量为 0 或窗口隐藏（hidden）时绝不发声、不调用宿主
 */

export type SoundEvent = 'step' | 'enter' | 'hover' | 'click' | 'notice' | 'done' | 'approval' | 'error' | 'harvest'

export interface ToneNote {
  readonly freq: number
  readonly durationMs: number
}

/** 事件到 8-bit 音序的确定性映射（规格 pixel-office-sound-engine 的映射表；提醒 kind 经 soundEventForNotice 归到前八类）。 */
export const SOUND_PATTERNS: Readonly<Record<SoundEvent, readonly ToneNote[]>> = {
  // 短促低频脚步
  step: [{ freq: 160, durationMs: 40 }],
  // 上行进入房间
  enter: [
    { freq: 392, durationMs: 50 },
    { freq: 523, durationMs: 70 }
  ],
  // 高频轻悬停
  hover: [{ freq: 1175, durationMs: 18 }],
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
  click: [{ freq: 880, durationMs: 25 }],
  // 农场收获（pixel-town-harvest）：固定 3 音、比 done 更高更短促的亮丽上行，与既有 8 事件可区分
  harvest: [
    { freq: 659, durationMs: 55 },
    { freq: 880, durationMs: 55 },
    { freq: 1175, durationMs: 100 }
  ]
}

/** 音量取 0–100 的整数；非有限数回退默认 70。 */
export const DEFAULT_SOUND_VOLUME = 70

/** 把任意数值收成 0–100 的整数音量（NaN/Infinity 回退默认）。 */
export function clampSoundVolume(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SOUND_VOLUME
  return Math.min(100, Math.max(0, Math.round(value)))
}

export interface SoundHost {
  isHidden(): boolean
  /** 按音序播放方波，volume 为 0–100 的整数音量。 */
  playNotes(notes: readonly ToneNote[], volume: number): void
}

export interface SoundPlayer {
  isMuted(): boolean
  setMuted(muted: boolean): void
  getVolume(): number
  setVolume(volume: number): void
  /** 静音、宿主隐藏或音量为 0 时返回 false 且不调用宿主；否则播放并返回 true。 */
  play(event: SoundEvent): boolean
}

export function createSoundPlayer(host: SoundHost, initialMuted = false, initialVolume: number = DEFAULT_SOUND_VOLUME): SoundPlayer {
  let muted = initialMuted
  let volume = clampSoundVolume(initialVolume)
  return {
    isMuted: () => muted,
    setMuted: (next: boolean) => {
      muted = next
    },
    getVolume: () => volume,
    setVolume: (next: number) => {
      volume = clampSoundVolume(next)
    },
    play(event: SoundEvent): boolean {
      if (muted || host.isHidden() || volume <= 0) return false
      host.playNotes(SOUND_PATTERNS[event], volume)
      return true
    }
  }
}

/** 需要用户决定或处理的提醒 kind（inbox-and-notices-043 的 16 种提醒之列）。 */
const DECISION_NOTICE_KINDS: ReadonlySet<string> = new Set(['question', 'view', 'approval', 'secret', 'connector', 'handoff', 'learning', 'mail', 'computer', 'goal', 'paused'])

/**
 * 应用内提醒 kind → 音效事件（规格 pixel-office-sound-engine 映射表的提醒部分）：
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

type AudioContextCtor = new () => AudioContext

/**
 * 浏览器侧 Web Audio 方波合成宿主：AudioContext 在闭包里懒创建一次并缓存复用（页面级单例），
 * 没有构造器或构造失败时静默降级（不抛、不阻断事件）；每个音符 gain = 0.04 × volume / 100。
 */
export function browserSoundHost(): SoundHost {
  let ctx: AudioContext | null = null
  const context = (): AudioContext | null => {
    if (ctx !== null) return ctx
    const Ctor = (globalThis as { AudioContext?: AudioContextCtor }).AudioContext
    if (typeof Ctor !== 'function') return null
    try {
      ctx = new Ctor()
    } catch {
      return null
    }
    return ctx
  }
  return {
    isHidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
    playNotes(notes: readonly ToneNote[], volume: number): void {
      const audio = context()
      if (audio === null) return
      let at = audio.currentTime
      for (const note of notes) {
        const osc = audio.createOscillator()
        const gain = audio.createGain()
        osc.type = 'square'
        osc.frequency.value = note.freq
        gain.gain.value = (0.04 * volume) / 100
        osc.connect(gain)
        gain.connect(audio.destination)
        osc.start(at)
        const sec = note.durationMs / 1000
        osc.stop(at + sec)
        at += sec
      }
    }
  }
}

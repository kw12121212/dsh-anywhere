/**
 * Electron 像素版 Bot 浏览器查看器纯逻辑：
 * - 持有状态派生（bot-using / handoff / user-taken / stopped）与按宿主能力控制可用动作
 * - 可见且在线时约 2 秒单飞轮询控制器，支持代际过期丢弃与 bot/browser-off 自动停止
 * - 快照仅存于内存，脱敏日志摘要绝不含图像、页面标题与 URL
 */

export const BROWSER_POLL_INTERVAL_MS = 2000

export interface BrowserHold {
  by: 'bot' | 'user'
  reason?: string
  note?: string
  callId?: string
  sessionId?: string
}

export type BrowserHoldState = 'bot-using' | 'handoff' | 'user-taken' | 'stopped'

export interface BrowserFrame {
  mime: string
  data: string
  url: string
  title: string
}

export type BrowserFrameStatus =
  | { kind: 'ok'; frame: BrowserFrame }
  | { kind: 'browser-off' }
  | { kind: 'not-open' }
  | { kind: 'error'; code?: string; message?: string }

export interface BrowserControls {
  canTakeover: boolean
  canGiveBack: boolean
  canStop: boolean
}

/** 派生 Bot 浏览器持有状态（按 browser-endpoints-0310 契约）。 */
export function deriveBrowserHoldState(hold: BrowserHold | null | undefined): BrowserHoldState {
  if (!hold) {
    return 'bot-using'
  }
  if (hold.by === 'bot') {
    return 'handoff'
  }
  if (hold.reason === 'stopped') {
    return 'stopped'
  }
  return 'user-taken'
}

/** 按宿主桌面通道能力（state.browser）、只读状态与当前持有状态决定可用控制按钮。 */
export function resolveBrowserControls(
  hostBrowserEnabled: boolean,
  holdState: BrowserHoldState,
  readOnly: boolean
): BrowserControls {
  if (readOnly) {
    return { canTakeover: false, canGiveBack: false, canStop: false }
  }
  return {
    canTakeover: hostBrowserEnabled && (holdState === 'bot-using' || holdState === 'handoff'),
    canGiveBack: hostBrowserEnabled && (holdState === 'user-taken' || holdState === 'handoff'),
    canStop: true
  }
}

/** 将 browser-frame 应答映射为查看器状态；bot/browser-off 与 bot/not-found 独立归类。 */
export function classifyBrowserFrameResult(
  result: { ok: true; value: BrowserFrame } | { ok: false; code?: string; message?: string }
): BrowserFrameStatus {
  if (result.ok) {
    return { kind: 'ok', frame: result.value }
  }
  if (result.code === 'bot/browser-off') {
    return { kind: 'browser-off' }
  }
  if (result.code === 'bot/not-found') {
    return { kind: 'not-open' }
  }
  return { kind: 'error', code: result.code, message: result.message }
}

/**
 * 单飞 + 代际门控的浏览器快照轮询状态机（纯状态机，定时器由宿主视图驱动）。
 * - 仅在 visible && online && !stoppedByHostOff 时允许发起新一轮请求
 * - 同一时刻只允许一个在途请求（inFlight）
 * - 切换 botId 或重置时递增 gen，旧代际返回结果直接丢弃
 * - 收到 bot/browser-off 时置 stoppedByHostOff=true，不再继续轮询
 */
export class BrowserPollController {
  private gen = 0
  private inFlight = false
  private visible = false
  private online = false
  private stoppedByHostOff = false
  private botId: string | null = null
  private lastFrame: BrowserFrame | null = null

  setTarget(botId: string | null): void {
    if (this.botId === botId) {
      return
    }
    this.botId = botId
    this.gen += 1
    this.inFlight = false
    this.stoppedByHostOff = false
    this.lastFrame = null
  }

  setVisibility(visible: boolean): void {
    this.visible = visible
    if (!visible) {
      this.gen += 1
      this.inFlight = false
    }
  }

  setOnline(online: boolean): void {
    this.online = online
    if (!online) {
      this.gen += 1
      this.inFlight = false
    }
  }

  canPoll(): boolean {
    return Boolean(this.botId) && this.visible && this.online && !this.inFlight && !this.stoppedByHostOff
  }

  beginPoll(): { botId: string; gen: number } | null {
    if (!this.canPoll() || !this.botId) {
      return null
    }
    this.inFlight = true
    return { botId: this.botId, gen: this.gen }
  }

  finishPoll(tokenGen: number, status: BrowserFrameStatus): boolean {
    if (tokenGen !== this.gen) {
      return false
    }
    this.inFlight = false
    if (status.kind === 'browser-off') {
      this.stoppedByHostOff = true
      this.lastFrame = null
    } else if (status.kind === 'ok') {
      this.lastFrame = status.frame
    }
    return true
  }

  getFrame(): BrowserFrame | null {
    return this.lastFrame
  }

  isStoppedByHostOff(): boolean {
    return this.stoppedByHostOff
  }
}

/** 脱敏日志摘要：绝不包含 base64 图像数据、页面标题或 URL。 */
export function formatBrowserLogSummary(
  op: 'frame' | 'takeover' | 'give-back' | 'stop',
  status: string
): string {
  return `browser:${op} status=${status}`
}

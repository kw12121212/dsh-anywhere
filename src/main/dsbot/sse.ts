// GET /api/bot/feed 的 SSE 帧解析、轮换判定与退避（tech/dsbot-api：feed-rotation-resume-043）。
// 纯逻辑，可增量喂入任意切分的文本；与 Android core 的 SseParser / FeedSync 语义一致。

export interface SseFrame {
  event: string
  data: string
  id: string | null
}

export class SseParser {
  private buffer = ''
  private eventName: string | null = null
  private dataLines: string[] = []
  private frameId: string | null = null
  private sawId = false

  // lastEventId：最近一个已派发帧的 id（只在帧派发时更新；id 行之后、帧尾之前断开的半帧不推进）。
  lastEventId: string | null = null
  // rotated：本连接收到过服务端轮换注释 `: rotate`。
  rotated = false

  feed(chunk: string): SseFrame[] {
    const out: SseFrame[] = []
    this.buffer += chunk
    for (;;) {
      const nl = this.buffer.indexOf('\n')
      if (nl < 0) {
        break
      }
      const line = this.buffer.slice(0, nl).replace(/\r$/, '')
      this.buffer = this.buffer.slice(nl + 1)
      this.line(line, out)
    }
    return out
  }

  private line(line: string, out: SseFrame[]): void {
    if (line.startsWith(':')) {
      if (line.slice(1).trim() === 'rotate') {
        this.rotated = true
      }
      return
    }
    if (line === '') {
      this.dispatch(out)
      return
    }
    const colon = line.indexOf(':')
    const field = colon < 0 ? line : line.slice(0, colon)
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
    if (field === 'event') {
      this.eventName = value.trim()
    } else if (field === 'data') {
      this.dataLines.push(value)
    } else if (field === 'id' && !value.includes('\u0000')) {
      // SSE 规范：含 NUL 的 id 忽略；空 id 清空最近 id。
      this.frameId = value.trim() === '' ? null : value.trim()
      this.sawId = true
    }
  }

  private dispatch(out: SseFrame[]): void {
    if (this.dataLines.length > 0) {
      out.push({ event: this.eventName ?? 'message', data: this.dataLines.join('\n'), id: this.frameId })
      if (this.sawId) {
        this.lastEventId = this.frameId
      }
    }
    this.eventName = null
    this.dataLines = []
    this.frameId = null
    this.sawId = false
  }
}

// 正常结束被视为轮换所需的最短存活，防止服务端立即关流造成零延迟重连循环。
export const ROTATION_MIN_LIFETIME_MS = 1_000
export const BACKOFF_MAX_MS = 60_000

// isRotation：存活不少于 1 秒，且收到 rotate 注释，或收到过带 id 的帧并由服务端正常关流。
export function isRotation(rotated: boolean, lastEventId: string | null, cleanEnd: boolean, lifetimeMs: number): boolean {
  return lifetimeMs >= ROTATION_MIN_LIFETIME_MS && (rotated || (lastEventId !== null && cleanEnd))
}

// backoffMs：1s、2s、4s … 封顶 60s。
export function backoffMs(attempt: number): number {
  const exponent = Math.min(Math.max(attempt, 0), 16)
  return Math.min(1_000 * 2 ** exponent, BACKOFF_MAX_MS)
}

// sendableEventId：含控制字符的游标不作为 Last-Event-ID 发送。
export function sendableEventId(id: string | null): string | null {
  return id !== null && !/[\u0000-\u001f\u007f]/.test(id) ? id : null
}

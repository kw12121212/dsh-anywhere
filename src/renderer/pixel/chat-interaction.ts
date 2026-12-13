/**
 * Electron 像素版聊天交互纯逻辑（electron-office-chat-interaction）：
 * - @提及候选过滤与按实际下发 mentionRefs 高亮（vault 脱敏删除 mentionRefs 时安全退回纯文本）
 * - 引用其他聊天摘要构造
 * - 忙碌时排队插话门控（按 live/state 字段存在门控，不依赖 hello capabilities）
 * - state.imageLimits 附件数量与大小校验（缺失时不显示附件入口）
 */

export interface MentionRef {
  readonly start: number
  readonly end: number
  readonly botId?: string
  readonly name?: string
}

export interface TextSegment {
  readonly text: string
  readonly mention: boolean
  readonly botId?: string
}

export interface ImageLimits {
  readonly maxBytes: number
  readonly maxFileBytes: number
  readonly maxImagesPerMessage: number
  readonly maxMessageImageBytes: number
}

export interface AttachmentCandidate {
  readonly name: string
  readonly kind: 'image' | 'file'
  readonly bytes: number
}

function asObj(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function asPosInt(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : null
}

/**
 * 按实际下发的 mentionRefs 切分高亮片段（degrade-vault-redaction）：
 * - mentionRefs 缺失或越界时安全退回纯文本，不假定存在或与原文等长。
 */
export function splitMentionSegments(text: string, mentionRefs: readonly MentionRef[] | null | undefined): readonly TextSegment[] {
  if (!Array.isArray(mentionRefs) || mentionRefs.length === 0) {
    return [{ text, mention: false }]
  }
  const valid = mentionRefs
    .filter((r) => Number.isInteger(r.start) && Number.isInteger(r.end) && r.start >= 0 && r.end > r.start && r.end <= text.length)
    .sort((a, b) => a.start - b.start)
  if (valid.length === 0) return [{ text, mention: false }]

  const segments: TextSegment[] = []
  let cursor = 0
  for (const ref of valid) {
    if (ref.start < cursor) continue
    if (ref.start > cursor) segments.push({ text: text.slice(cursor, ref.start), mention: false })
    segments.push({ text: text.slice(ref.start, ref.end), mention: true, botId: ref.botId })
    cursor = ref.end
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), mention: false })
  return segments
}

/** 根据输入框末尾 @词 过滤候选成员。 */
export function filterMentionCandidates(
  members: readonly { readonly id: string; readonly name: string }[],
  draft: string
): readonly { readonly id: string; readonly name: string }[] {
  const m = /@([^\s@]*)$/.exec(draft)
  if (m === null) return []
  const needle = (m[1] ?? '').toLowerCase()
  return members.filter((mem) => mem.name.toLowerCase().includes(needle))
}

/** 构造引用其他聊天摘要的发送前缀。 */
export function buildQuoteBlock(sourceTitle: string, excerpt: string): string {
  const clean = excerpt.trim().replace(/\r\n/g, '\n').slice(0, 400)
  const quoted = clean
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
  return `> [${sourceTitle}]\n${quoted}\n\n`
}

/** 忙碌时排队插话门控：按当前目标在 live.work.bots / live.work.steered 中是否真正在忙判定。 */
export function canSteerWhenBusy(live: unknown, targetId?: string): boolean {
  const work = asObj(asObj(live)?.work)
  if (work === null) return false
  const bots = asObj(work.bots)
  const steered = asObj(work.steered)
  if (targetId !== undefined) {
    const botWork = bots?.[targetId]
    const steeredWork = steered?.[targetId]
    const botBusy = botWork !== undefined && botWork !== null && botWork !== false
    const steeredBusy = steeredWork !== undefined && steeredWork !== null && steeredWork !== false
    return botBusy || steeredBusy
  }
  return (bots !== null && Object.keys(bots).length > 0) || (steered !== null && Object.keys(steered).length > 0)
}

/** 解码 state.imageLimits；缺失时返回 null（调用方据此隐藏附件入口）。 */
export function decodeImageLimits(state: unknown): ImageLimits | null {
  const raw = asObj(asObj(state)?.imageLimits)
  if (raw === null) return null
  const maxBytes = asPosInt(raw.maxBytes) ?? 16 * 1024 * 1024
  const maxFileBytes = asPosInt(raw.maxFileBytes) ?? 64 * 1024 * 1024
  const maxImagesPerMessage = asPosInt(raw.maxImagesPerMessage) ?? 8
  const maxMessageImageBytes = asPosInt(raw.maxMessageImageBytes) ?? maxBytes * maxImagesPerMessage
  return { maxBytes, maxFileBytes, maxImagesPerMessage, maxMessageImageBytes }
}

/** 按 imageLimits 校验待发送附件批次。 */
export function validateAttachments(
  limits: ImageLimits | null,
  items: readonly AttachmentCandidate[]
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (limits === null) return { ok: false, reason: 'attachments-unsupported' }
  let imageCount = 0
  let imageBytes = 0
  for (const item of items) {
    if (item.kind === 'image') {
      imageCount += 1
      imageBytes += item.bytes
      if (item.bytes > limits.maxBytes) return { ok: false, reason: 'image-too-large' }
    } else if (item.bytes > limits.maxFileBytes) {
      return { ok: false, reason: 'file-too-large' }
    }
  }
  if (imageCount > limits.maxImagesPerMessage) return { ok: false, reason: 'too-many-images' }
  if (imageBytes > limits.maxMessageImageBytes) return { ok: false, reason: 'total-images-too-large' }
  return { ok: true }
}

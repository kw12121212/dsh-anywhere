/**
 * Electron 像素版 Bot 与群管理、头像库与工作文件夹纯逻辑（electron-office-manage-bots）：
 * - 重名检查、群回复模式有效判定（shownMode）、乐观写补丁与应用/失败回滚
 * - 头像库魔数（PNG/JPEG/WebP/GIF）与 160000 字符 / 119982 字节上限校验
 * - 工作文件夹隐藏项过滤与代际防过期追踪
 */

export const MAX_AVATAR_DATA_URL_CHARS = 160_000
export const MAX_AVATAR_BYTES = 119_982

export interface OptimisticPatch<T extends Record<string, unknown>> {
  readonly id: string
  readonly fields: Partial<T>
}

/** 重名检查（不区分大小写，忽略自身 id）。 */
export function hasDuplicateName(
  existing: readonly { readonly id: string; readonly name: string }[],
  candidateName: string,
  ignoreId?: string
): boolean {
  const norm = candidateName.trim().toLowerCase()
  if (norm.length === 0) return false
  return existing.some((item) => item.id !== ignoreId && item.name.trim().toLowerCase() === norm)
}

/** 群回复模式有效判定（room-manage-endpoints-0310）：仅 mode==='admin' 且管理员仍在团队 Bot 集合内为 admin，否则 everyone。 */
export function effectiveRoomMode(mode: string | null | undefined, adminId: string | null | undefined, botIds: ReadonlySet<string>): 'admin' | 'everyone' {
  return mode === 'admin' && typeof adminId === 'string' && botIds.has(adminId) ? 'admin' : 'everyone'
}

/** 叠加乐观补丁到列表项；写失败时调用方丢弃补丁即自然回滚。 */
export function applyOptimisticPatches<T extends { readonly id: string } & Record<string, unknown>>(
  items: readonly T[],
  patches: readonly OptimisticPatch<T>[]
): readonly T[] {
  if (patches.length === 0) return items
  const byId = new Map<string, Partial<T>>()
  for (const p of patches) {
    byId.set(p.id, { ...(byId.get(p.id) ?? {}), ...p.fields })
  }
  return items.map((item) => {
    const patch = byId.get(item.id)
    return patch ? ({ ...item, ...patch } as T) : item
  })
}

/** 按魔数识别允许的头像图片 MIME（PNG / JPEG / WebP / GIF）。 */
export function detectAvatarMime(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif'
  return null
}

/** 校验头像字节与 data URL 上限（avatar-library-endpoints-0310）。 */
export function validateAvatarUpload(
  bytes: Uint8Array,
  dataUrl: string
): { readonly ok: true; readonly mime: string } | { readonly ok: false; readonly reason: string } {
  const mime = detectAvatarMime(bytes)
  if (mime === null) return { ok: false, reason: 'unsupported-format' }
  if (bytes.byteLength > MAX_AVATAR_BYTES) return { ok: false, reason: 'bytes-exceeded' }
  if (dataUrl.length > MAX_AVATAR_DATA_URL_CHARS) return { ok: false, reason: 'data-url-exceeded' }
  return { ok: true, mime }
}

export interface FolderEntry {
  readonly name: string
  readonly path: string
  readonly hidden: boolean
}

/** 过滤工作文件夹列表：默认隐藏点文件/隐藏项。 */
export function filterFolderEntries(entries: readonly FolderEntry[], showHidden: boolean): readonly FolderEntry[] {
  return showHidden ? entries : entries.filter((e) => !e.hidden && !e.name.startsWith('.'))
}

/** 代际防过期令牌：慢目录响应晚于新目录请求返回时丢弃。 */
export function createGenerationGuard(): { next(): number; isLatest(gen: number): boolean } {
  let current = 0
  return {
    next: () => ++current,
    isLatest: (gen: number) => gen === current
  }
}

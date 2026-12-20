// 聊天对话框纯逻辑（electron-office-fullscreen-scene；design 决策 dialog-state-shortcut-focus、dialog-avatar-and-title）：
// 当前聊天目标判定、收起偏好的读写（localStorage，损坏与存储异常一律静默回退默认展开）、收起/展开快捷键 Ctrl/Cmd+Shift+D 的匹配、
// 头像来源解析与像素小人头部裁剪。不做 DOM 写操作、不依赖 React；存储只经参数注入或运行时全局取得，访问都包在 try/catch 里。
// 规格依据：pixel-office-chat-dialog-toggle（快捷键与既有快捷键、菜单加速键不冲突；按目标记忆；头像只进对话框 DOM，不进场景只读字段）。

import type { Appearance } from '../../main/scene/appearance'
import { type Atlas, type CharacterFrame, readImageIndices } from '../../main/scene/atlas'
import { resolvePart } from './draw-floor'

/** 对话框目标的种类：群聊（建筑）或 Bot 私聊。 */
export type DialogKind = 'room' | 'bot'

/** 当前聊天对话框的目标；targetId 就是建筑 id 或 Bot id。 */
export interface DialogTarget {
  readonly kind: DialogKind
  readonly id: string
}

/** dialogTargetFor 只读导航的这两个字段。 */
export interface DialogNavLike {
  readonly level: string
  readonly roomId: string | null
}

/**
 * 当前导航对应的对话框目标：room 级且有目标 id 时，目标是团队里已知的建筑即群聊，否则按 Bot 私聊；小镇全景没有对话框。
 * room 传入时只在它的 id 与导航目标一致时才算群聊。
 */
export function dialogTargetFor(nav: DialogNavLike, room?: { readonly id: string } | null): DialogTarget | null {
  if (nav.level !== 'room' || nav.roomId === null) return null
  if (room !== undefined && room !== null && room.id === nav.roomId) return { kind: 'room', id: nav.roomId }
  return { kind: 'bot', id: nav.roomId }
}

// ---------- 收起偏好 ----------

/** localStorage 键：值为 JSON 对象 `{ [targetId]: true }`，只记录收起的目标；没有记录即默认展开。 */
export const CHAT_DIALOG_PREFS_KEY = 'dsh.pixel.chat.dialog.collapsed'

/** 收起偏好表：键是 targetId，值恒为 true。 */
export type ChatDialogPrefs = Readonly<Record<string, true>>

/** 偏好存储所需的最小接口（与 localStorage 兼容），测试里注入内存实现。 */
export interface DialogStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

function storageOf(storage?: DialogStorage | null): DialogStorage | null {
  if (storage !== undefined) return storage
  try {
    const global = globalThis as { localStorage?: DialogStorage }
    return typeof global.localStorage === 'undefined' ? null : (global.localStorage ?? null)
  } catch {
    return null
  }
}

function emptyPrefs(): Record<string, true> {
  return Object.create(null) as Record<string, true>
}

/** 读收起偏好：键缺失、JSON 损坏、不是对象、取值不是 true、存储抛错，一律回退空对象（默认展开），不抛错。 */
export function readChatDialogPrefs(storage?: DialogStorage | null): ChatDialogPrefs {
  try {
    const raw = storageOf(storage)?.getItem(CHAT_DIALOG_PREFS_KEY)
    if (typeof raw !== 'string' || raw === '') return emptyPrefs()
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return emptyPrefs()
    const prefs = emptyPrefs()
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value === true) prefs[key] = true
    }
    return prefs
  } catch {
    return emptyPrefs()
  }
}

/** 写回收起偏好：只剩 true 的条目；表为空时删键（存储不支持删键则写 `{}`）。存储抛错时静默返回 false。 */
export function writeChatDialogPrefs(prefs: ChatDialogPrefs, storage?: DialogStorage | null): boolean {
  try {
    const store = storageOf(storage)
    if (store === null) return false
    const entries = Object.entries(prefs).filter(([, value]) => value === true)
    if (entries.length === 0) {
      if (typeof store.removeItem === 'function') store.removeItem(CHAT_DIALOG_PREFS_KEY)
      else store.setItem(CHAT_DIALOG_PREFS_KEY, '{}')
      return true
    }
    const out: Record<string, true> = emptyPrefs()
    for (const [key] of entries) out[key] = true
    store.setItem(CHAT_DIALOG_PREFS_KEY, JSON.stringify(out))
    return true
  } catch {
    return false
  }
}

/** 某目标的对话框是否收起：只有记录为 true 才算收起，其余一律展开。 */
export function isChatDialogCollapsed(prefs: ChatDialogPrefs, targetId: string): boolean {
  return Object.hasOwn(prefs, targetId) && prefs[targetId] === true
}

/**
 * 在偏好表里记录某目标的收起 / 展开（不改入参）：展开即移除该条目；状态没变时返回原表。
 * 调用方拿返回的表更新自己的状态并经 writeChatDialogPrefs 写回（外壳把表放在 state 里、与 localStorage 保持一致）。
 */
export function withChatDialogCollapsed(prefs: ChatDialogPrefs, targetId: string, collapsed: boolean): ChatDialogPrefs {
  if (isChatDialogCollapsed(prefs, targetId) === collapsed) return prefs
  const next: Record<string, true> = emptyPrefs()
  for (const [key, value] of Object.entries(prefs)) if (value === true) next[key] = true
  if (collapsed) next[targetId] = true
  else delete next[targetId]
  return next
}

/** 从偏好表里移除某目标的收起记录（不改入参）：主动打开聊天时写回展开用；没有记录时返回原表。 */
export function withoutChatDialogCollapsed(prefs: ChatDialogPrefs, targetId: string): ChatDialogPrefs {
  return withChatDialogCollapsed(prefs, targetId, false)
}

/** 记录某目标的收起/展开并写回：展开即移除该条目；状态没变时不写存储。返回写回后的偏好。 */
export function setChatDialogCollapsed(targetId: string, collapsed: boolean, storage?: DialogStorage | null): ChatDialogPrefs {
  const current = readChatDialogPrefs(storage)
  const next = withChatDialogCollapsed(current, targetId, collapsed)
  if (next !== current) writeChatDialogPrefs(next, storage)
  return next
}

/** 主动打开聊天：清除该目标的收起记录并写回展开（没有记录时不写存储）。返回写回后的偏好。 */
export function clearChatDialogCollapsed(targetId: string, storage?: DialogStorage | null): ChatDialogPrefs {
  const current = readChatDialogPrefs(storage)
  const next = withoutChatDialogCollapsed(current, targetId)
  if (next !== current) writeChatDialogPrefs(next, storage)
  return next
}

// ---------- 快捷键 ----------

/** 快捷键的可读写法（顶栏按钮的 title 与文档用）。 */
export const DIALOG_SHORTCUT_LABEL = 'Ctrl/Cmd+Shift+D'

/** isDialogShortcut 只读键盘事件的这几个字段。 */
export interface DialogShortcutEvent {
  readonly key: string
  readonly shiftKey: boolean
  readonly altKey: boolean
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly repeat?: boolean
}

/**
 * 收起/展开快捷键 Ctrl/Cmd+Shift+D：macOS 按 metaKey、其余平台按 ctrlKey，shiftKey 为真且没有 altKey；
 * 另一个修饰键不同时按下（macOS 的 Ctrl+Cmd+D 是系统查词快捷键，不抢）。按住不放的重复事件不匹配。
 * 与既有像素快捷键 K / 1 / Shift+B / Shift+A / Shift+M / Shift+J / Shift+S 及菜单加速键
 * CmdOrCtrl+R / Shift+O / `,` 的键位都不同，不会同时命中。
 */
export function isDialogShortcut(event: DialogShortcutEvent, platform: string): boolean {
  if (event.repeat === true) return false
  if (event.key.toLowerCase() !== 'd') return false
  if (!event.shiftKey || event.altKey) return false
  return platform === 'darwin' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
}

// ---------- 头像来源 ----------

/**
 * 头像来源：image 是可直接用的 data:image/ 图片；ref 是 imageRef，需要经白名单 avatar 端点取图
 * （Bot 用 { botId }、群聊用 { roomId }）；fallback 表示没有可用头像（Bot 画像素小人头部帧，群聊画建筑招牌）。
 */
export type AvatarSource =
  | { readonly kind: 'image'; readonly image: string }
  | { readonly kind: 'ref'; readonly ref: string; readonly by: 'botId' | 'roomId' }
  | { readonly kind: 'fallback' }

/** 可直接用作 img src 的头像图片：非空字符串且以 data:image/ 开头（CSP 只放行 data:image/）。 */
export function isAvatarImage(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('data:image/') && value.length > 'data:image/'.length
}

/**
 * 解析头像来源（与 ManageBotsPanel 同源）：raw 是 state.bots[].avatar 或 state.rooms[].avatar。
 * image 必须是 data:image/ 图片才直接用；否则 imageRef 非空时标记需要调 avatar 端点；其余一律回退。
 */
export function resolveAvatarSource(kind: DialogKind, raw: unknown): AvatarSource {
  if (typeof raw !== 'object' || raw === null) return { kind: 'fallback' }
  const avatar = raw as { image?: unknown; imageRef?: unknown }
  if (isAvatarImage(avatar.image)) return { kind: 'image', image: avatar.image }
  if (typeof avatar.imageRef === 'string' && avatar.imageRef !== '') {
    return { kind: 'ref', ref: avatar.imageRef, by: kind === 'bot' ? 'botId' : 'roomId' }
  }
  return { kind: 'fallback' }
}

/** avatar 端点应答 value 里的图像：{ image } 中的 data:image/ 字符串；缺失或非法一律 null（调用方静默回退）。 */
/** 头像的稳定 key（electron-office-fullscreen-scene，铁匠实现评审 B1）：按头像的「值」而不是对象引用派生——团队数据每次经 IPC
 *  推送都是新对象，同值头像不该重取；目标或头像值变了 key 才变。DialogAvatar 的 memo / effect / 失败状态都依赖它。 */
export function avatarKeyOf(target: DialogTarget, source: AvatarSource): string {
  const prefix = `${target.kind}:${target.id}`
  if (source.kind === 'image') return `${prefix}|image:${source.image}`
  if (source.kind === 'ref') return `${prefix}|ref:${source.ref}`
  return `${prefix}|fallback`
}

export function imageFromAvatarResponse(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null
  const image = (value as { image?: unknown }).image
  return isAvatarImage(image) ? image : null
}

// ---------- 像素小人头部裁剪 ----------

/** 调色板下标位图里的矩形（帧坐标，源像素）。 */
export interface IndexRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 调色板下标位图：每像素一个调色板下标，0 为透明。 */
export interface IndexImage {
  readonly width: number
  readonly height: number
  readonly pixels: Uint8Array
}

/** 头部裁剪区的边长（源像素）：放大到 32×32 显示。 */
export const HEAD_CROP_SIZE = 16

/** 头部裁剪取并集的三个叠层槽位（帧清单 layouts）：头、头发、帽子。 */
const HEAD_SLOT_NAMES: readonly string[] = ['head', 'hair', 'hat']

/**
 * 头部裁剪区：由帧清单指定布局里 head / hair / hat 三个槽位的部件几何求并集（部件模板里的 {dir} 取布局名，
 * {hair} 等外观变体取全部变体），再水平取并集中心、竖直向下巴（并集底边）对齐，扩成 16×16。
 * 坐标完全由部件几何算出，不写死；并集任一边超过 16 时抛错（素材变大时头像需要重新设计，单测会先转红）。
 * 当前 down 布局：头 14×14 在 (9,4)、发 16×8 在 (8,3)、帽 14×6 在 (9,3)，并集 x 8..23、y 3..17，裁剪区即 x=8..23、y=2..17。
 */
export function headCropRect(atlas: Pick<Atlas, 'layouts' | 'images'>, layout = 'down'): IndexRect {
  let left = Number.POSITIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  for (const slot of atlas.layouts.get(layout) ?? []) {
    if (!HEAD_SLOT_NAMES.includes(slot.slot)) continue
    const template = slot.part.replace('{dir}', layout)
    const fixed = template.split('{')[0] ?? ''
    const hasVariant = template !== fixed
    for (const image of atlas.images.values()) {
      if (hasVariant ? !image.id.startsWith(fixed) : image.id !== fixed) continue
      left = Math.min(left, slot.dx)
      top = Math.min(top, slot.dy)
      right = Math.max(right, slot.dx + image.width)
      bottom = Math.max(bottom, slot.dy + image.height)
    }
  }
  if (!(right > left && bottom > top)) throw new Error(`chat-dialog: layout ${layout} has no head/hair/hat parts`)
  if (right - left > HEAD_CROP_SIZE || bottom - top > HEAD_CROP_SIZE) {
    throw new Error(`chat-dialog: head parts of layout ${layout} (${right - left}x${bottom - top}) exceed ${HEAD_CROP_SIZE}x${HEAD_CROP_SIZE}`)
  }
  const centerX = Math.floor((left + right) / 2)
  return { x: centerX - HEAD_CROP_SIZE / 2, y: bottom - HEAD_CROP_SIZE, width: HEAD_CROP_SIZE, height: HEAD_CROP_SIZE }
}

/**
 * 按外观把一帧小人合成为调色板下标位图（与场景绘制同一套槽位顺序与部件解析规则：resolvePart）：
 * 后画的槽位覆盖先画的，透明像素不覆盖。只读图集，不改任何数据。
 */
export function composeCharacterIndices(atlas: Atlas, frame: CharacterFrame, appearance: Appearance): IndexImage {
  const { width, height } = atlas.characterFrame
  const pixels = new Uint8Array(width * height)
  for (const slot of atlas.layouts.get(frame.layout) ?? []) {
    const partId = resolvePart(slot, frame.resolvedDir, appearance)
    const image = partId === null ? undefined : atlas.images.get(partId)
    if (image === undefined) continue
    const source = readImageIndices(atlas, image)
    for (let row = 0; row < image.height; row++) {
      const y = slot.dy + frame.bob + row
      if (y < 0 || y >= height) continue
      for (let col = 0; col < image.width; col++) {
        const x = slot.dx + col
        const index = source[row * image.width + col] ?? 0
        if (index !== 0 && x >= 0 && x < width) pixels[y * width + x] = index
      }
    }
  }
  return { width, height, pixels }
}

/** 从下标位图里裁出一块（通常用 headCropRect）：越界位置取 0（透明）。 */
export function cropHeadPixels(image: IndexImage, rect: IndexRect): IndexImage {
  const pixels = new Uint8Array(rect.width * rect.height)
  for (let row = 0; row < rect.height; row++) {
    const y = rect.y + row
    for (let col = 0; col < rect.width; col++) {
      const x = rect.x + col
      if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue
      pixels[row * rect.width + col] = image.pixels[y * image.width + x] ?? 0
    }
  }
  return { width: rect.width, height: rect.height, pixels }
}

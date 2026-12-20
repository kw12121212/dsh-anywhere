// 村民好感度心数（pixel-town-friendship）：成员名片与 Bot 私聊对话框标题区共用的只读展示。
// 心数只读账本推算，这里不另存、不衰减；图标与文字都在同一个 role=img 的 span 里，可读名称经 I18n，
// 不新增可聚焦元素（名片与标题区原有的按钮、页签、Tab 顺序不变）。
import { SHELL_STRINGS } from './i18n'
import { PixelIcon } from './PixelIcon'
import type { Lang } from './status'
import { FRIENDSHIP_MAX_HEARTS, sanitizeCount } from './town-friendship'

export interface FriendshipHeartsProps {
  lang: Lang
  hearts: number
  /** 可选的测试锚点；不传时不输出 data-testid。 */
  testId?: string
}

/** 心数归一：非有限或负数按 0、向下取整、夹到 0..10；名片上的 data-hearts 与组件显示用同一口径。 */
export function normalizeHearts(value: unknown): number {
  return Math.min(FRIENDSHIP_MAX_HEARTS, sanitizeCount(value))
}

export function FriendshipHearts({ lang, hearts, testId }: FriendshipHeartsProps): preact.JSX.Element {
  const value = normalizeHearts(hearts)
  const s = SHELL_STRINGS[lang]
  return (
    <span class="pixel-hearts" data-testid={testId} data-hearts={value} role="img" aria-label={s.friendshipHeartsAria(value)}>
      <PixelIcon name="heart" />
      <span class="pixel-hearts__text">{s.friendshipHeartsText(value)}</span>
    </span>
  )
}

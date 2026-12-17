// 聊天对话框头像（electron-office-fullscreen-scene，design 决策 dialog-avatar-and-title）：
// 自定义头像（state 里的 avatar.image，或 imageRef 经白名单 avatar 端点取回的图）只接受 data:image/，直接显示、加载失败回退；
// Bot 没有可用头像时回退像素小人头部帧（按外观合成 idle 首帧，裁 headCropRect 的 16×16 头部区放大到 32×32）；
// 群聊回退建筑招牌（房顶图标，名称与成员数在可读名称里）。头像只进对话框 DOM：不写场景只读字段、不进场景绘制、不写日志或落盘。
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { type Appearance, paletteFor } from '../../main/scene/appearance'
import type { Atlas } from '../../main/scene/atlas'
import { firstFrame } from './draw-floor'
import { avatarKeyOf, composeCharacterIndices, cropHeadPixels, headCropRect, imageFromAvatarResponse, resolveAvatarSource, type DialogTarget } from './chat-dialog'
import { SHELL_STRINGS } from './i18n'
import { PixelIcon } from './PixelIcon'
import type { Lang } from './status'

export interface DialogAvatarProps {
  lang: Lang
  target: DialogTarget
  /** 当前聊天对象的名字（Bot 名或建筑名），用于可读名称。 */
  name: string
  /** 群聊的成员数（建筑招牌的可读名称）。 */
  memberCount: number
  /** state 里的头像字段（state.bots[].avatar 或 state.rooms[].avatar）。 */
  avatarRaw: unknown
  /** Bot 的外观（像素小人头部帧回退用）；群聊或未知时为 null。 */
  appearance: Appearance | null
  atlas: Atlas | null
}

/** 头像显示尺寸（CSS 像素）：16×16 头部裁剪放大 2 倍。 */
export const AVATAR_PX = 32

export function DialogAvatar({ lang, target, name, memberCount, avatarRaw, appearance, atlas }: DialogAvatarProps): preact.JSX.Element {
  const s = SHELL_STRINGS[lang]
  // 按值派生稳定 key（铁匠实现评审 B1）：团队数据每次推送都是新对象，头像值不变时 key 不变——下面的 memo、effect 与失败状态都不重置
  const rawSource = resolveAvatarSource(target.kind, avatarRaw)
  const avatarKey = avatarKeyOf(target, rawSource)
  const source = useMemo(() => rawSource, [avatarKey])
  // imageRef 取回的图与「加载失败」都绑定当时的 key：头像值没变就一直沿用，值变了自然失效，不需要在渲染期 setState 清空
  const [refState, setRefState] = useState<{ key: string; image: string | null } | null>(null)
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  // imageRef：经白名单 avatar 端点取图（Bot 用 botId、群聊用 roomId）；只在 key 变化时请求一次，切走后迟到的应答丢弃
  //（清理函数置 cancelled，应答也只写回自己那个 key：Alice 的迟到应答不会覆盖 Bob 的头像）；
  // 失败、超时或应答里的图不是 data:image/ 一律静默回退。
  useEffect(() => {
    if (source.kind !== 'ref') return
    const payload = source.by === 'botId' ? { botId: target.id } : { roomId: target.id }
    let cancelled = false
    const call = typeof window === 'undefined' ? undefined : window.dshPixel?.call
    if (call === undefined) return
    call('avatar', payload)
      .then((res) => {
        if (cancelled) return
        setRefState({ key: avatarKey, image: res?.ok ? imageFromAvatarResponse(res.value) : null })
      })
      .catch(() => {
        if (!cancelled) setRefState({ key: avatarKey, image: null })
      })
    return () => {
      cancelled = true
    }
  }, [avatarKey, source, target.id])

  const failed = failedKey === avatarKey
  const refImage = refState !== null && refState.key === avatarKey ? refState.image : null
  const image = failed ? null : source.kind === 'image' ? source.image : source.kind === 'ref' ? refImage : null
  const showHeadFrame = image === null && target.kind === 'bot'

  // 像素小人头部帧：裁剪像素的调色板下标按外观解析成颜色（paletteFor），每个源像素画成 2×2
  useEffect(() => {
    if (!showHeadFrame || atlas === null || appearance === null) return
    const canvas = canvasRef.current
    if (canvas === null) return
    const ctx = canvas.getContext('2d')
    if (ctx === null) return
    const frame = firstFrame(atlas, 'idle', 'down')
    if (frame === null) return
    const crop = cropHeadPixels(composeCharacterIndices(atlas, frame, appearance), headCropRect(atlas))
    const palette = paletteFor(atlas, appearance, null)
    const scale = AVATAR_PX / crop.width
    const out = ctx.createImageData(AVATAR_PX, AVATAR_PX)
    for (let y = 0; y < AVATAR_PX; y++) {
      for (let x = 0; x < AVATAR_PX; x++) {
        const index = crop.pixels[((y / scale) | 0) * crop.width + ((x / scale) | 0)] ?? 0
        const rgba = index === 0 ? { r: 0, g: 0, b: 0, a: 0 } : (palette[index] ?? { r: 0, g: 0, b: 0, a: 0 })
        const at = (y * AVATAR_PX + x) * 4
        out.data[at] = rgba.r
        out.data[at + 1] = rgba.g
        out.data[at + 2] = rgba.b
        out.data[at + 3] = rgba.a
      }
    }
    ctx.putImageData(out, 0, 0)
  }, [showHeadFrame, target.id, atlas, appearance])

  if (image !== null) {
    return <img class="pixel-chat-dialog__avatar" src={image} alt={s.avatarAria(name)} width={AVATAR_PX} height={AVATAR_PX} onError={() => setFailedKey(avatarKey)} />
  }
  if (target.kind === 'bot') {
    return <canvas ref={canvasRef} class="pixel-chat-dialog__avatar" width={AVATAR_PX} height={AVATAR_PX} role="img" aria-label={s.avatarAria(name)} />
  }
  return (
    <span class="pixel-chat-dialog__sign" role="img" aria-label={s.roomSignAria(name, memberCount)}>
      <PixelIcon name="house" />
    </span>
  )
}

// @vitest-environment node
// fix-android-pixel-chat-ime-and-layout：安卓像素办公室聊天界面的源码结构回归 + 对比度实算。
// 只读源码与 testdata/design/tokens.json，不跑构建；每条断言都能在对应改动回退时变红（变异演练见 evidence/rework/mutation-drill-*.log）。
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const appDir = join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere')
const paths = {
  screen: join(appDir, 'PixelOfficeScreen.kt'),
  panel: join(appDir, 'PixelChatPanel.kt'),
  dock: join(appDir, 'PendingDockViews.kt'),
  composer: join(appDir, 'ChatComposer.kt'),
  topbar: join(appDir, 'ShellTopBar.kt'),
  botPage: join(appDir, 'BotChatPage.kt'),
  roomPage: join(appDir, 'RoomChatPage.kt'),
  tokens: join(repoRoot, 'testdata/design/tokens.json'),
}
const read = (path: string): string => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1

/** 从 openIdx（指向开符号）起做括号配对，返回到匹配的闭符号为止的整段（含两端）。 */
function matching(src: string, openIdx: number, open: string, close: string): string {
  expect(src[openIdx], 'matching 必须指向开符号').toBe(open)
  let depth = 0
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === open) depth++
    else if (src[i] === close) {
      depth--
      if (depth === 0) return src.slice(openIdx, i + 1)
    }
  }
  throw new Error('括号不配对')
}

/** 函数全文（参数表 + 函数体）：signature 以函数名后的 `(` 结尾（文件中唯一）。 */
function funBody(src: string, signature: string): string {
  const start = src.indexOf(signature)
  expect(start, `missing ${signature}`).toBeGreaterThanOrEqual(0)
  expect(src.indexOf(signature, start + 1), `${signature} 必须唯一`).toBe(-1)
  const params = matching(src, start + signature.length - 1, '(', ')')
  const open = start + signature.length - 1 + params.length + src.slice(start + signature.length - 1 + params.length).indexOf('{')
  return src.slice(start, open) + matching(src, open, '{', '}')
}

/** 从 from 起（含）找第一个以 prefix 开头、随后第一个 `{` 的块（lambda / 尾随 lambda）。 */
function blockAfter(src: string, from: number, prefix: string): string {
  const at = src.indexOf(prefix, from)
  expect(at, `missing ${prefix.trim()} after ${from}`).toBeGreaterThanOrEqual(0)
  const open = src.indexOf('{', at)
  return src.slice(at, at) + matching(src, open, '{', '}')
}

/** 调用 / 定义全文：参数表 `(...)` + 紧随的尾随 lambda `{ ... }`（如 `Row(...) { ... }`）；prefix 以 `(` 结尾。 */
function callBody(src: string, at: number, prefix: string): string {
  expect(src.startsWith(prefix, at), `${prefix} 必须在 ${at}`).toBe(true)
  const params = matching(src, at + prefix.length - 1, '(', ')')
  const afterParams = at + prefix.length - 1 + params.length
  const open = src.indexOf('{', afterParams)
  expect(open, `${prefix} 之后要有尾随 lambda`).toBeGreaterThan(afterParams)
  // 参数表与 `{` 之间只能是空白（紧随）
  expect(src.slice(afterParams, open).trim(), `${prefix} 参数表与 lambda 之间`).toBe('')
  return src.slice(at, at) + params + ' ' + matching(src, open, '{', '}')
}

// ---- WCAG 对比度实算：读 tokens.json 真实色值，按 Android 团队主题的槽位语义合成（像素界面与经典界面同为团队主题） ----
const hex = (h: string): [number, number, number] => {
  const s = h.replace('#', '')
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)]
}
const channel = (v: number): number => {
  const c = v / 255
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}
const luminance = (h: string): number => {
  const [r, g, b] = hex(h)
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}
const contrast = (a: string, b: string): number => {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}
/** Compose `Color.copy(alpha)` 在背景上的合成结果（sRGB 分量线性插值）。 */
const blend = (fg: string, bg: string, alpha: number): string => {
  const f = hex(fg)
  const g = hex(bg)
  const out = f.map((v, i) => Math.round(alpha * v + (1 - alpha) * g[i]))
  return `#${out.map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

interface Tokens {
  themes: Record<string, { light: Record<string, string>; dark: Record<string, string> }>
}
const tokens = JSON.parse(read(paths.tokens)) as Tokens
/** 两组主题下 onSurfaceVariant 在 surfaceContainer 上的占位文字色 / 底色（Compose 槽位语义）：
 *  teamColorScheme：surfaceContainer 取 bg 与 card 两种可能底色（取更严的），onSurface = text，onSurfaceVariant = text @ 0.7。
 *  像素界面继承同一份团队配色，没有单独的固定色板（全部内置主题的实算见 android-pixel-hud-theme-follow.test.mts）。 */
const themeGroups = (): { name: string; fg: string; onSurface: string; bgs: string[] }[] => {
  const groups: { name: string; fg: string; onSurface: string; bgs: string[] }[] = []
  for (const mode of ['light', 'dark'] as const) {
    const theme = tokens.themes['deepseek']![mode]
    groups.push({
      name: mode === 'light' ? '经典浅' : '经典深',
      fg: blend(theme['text']!, theme['bg']!, 0.7),
      onSurface: theme['text']!,
      bgs: [theme['bg']!, theme['card']!],
    })
  }
  return groups
}

describe('安卓像素办公室聊天界面：群聊键盘、私聊标题、待处理卡限高、对比度、更多菜单（fix-android-pixel-chat-ime-and-layout）', () => {
  it('pixel-room-ime-consume：群聊竖屏外层 Column 保留 consumeWindowInsets(WindowInsets.ime)、不新增 imePadding，键盘可见时加条件 12dp 抬升（私聊叠加时房间层不抬）；宽屏分支不加；私聊 overlay 键盘可见即抬', () => {
    const src = read(paths.screen)
    // 群聊竖屏分支（场景在上、对话框贴底）：外层 Column 声明键盘 insets 已处理
    const roomPortraitAt = src.indexOf('// 竖屏：场景在上、对话框贴底')
    expect(roomPortraitAt, '群聊竖屏分支注释').toBeGreaterThanOrEqual(0)
    const column = blockAfter(src, roomPortraitAt, 'Column(')
    expect(column, '场景在上').toContain('Box(modifier = Modifier.weight(1f).fillMaxWidth()) { scene(Modifier.fillMaxSize()) }')
    expect(column, '对话框贴底').toContain('dialog(')
    expect(column, '只 consume、不自己 padding').not.toContain('imePadding')
    // fix-android-pixel-chat-ime-send-clearance：保留 consume，键盘可见时只补 12dp 抬升（系统整窗平移不动）
    const columnCall = callBody(src, src.indexOf('Column(', roomPortraitAt), 'Column(')
    expect(columnCall, '群聊竖屏保留 consume').toContain('.consumeWindowInsets(WindowInsets.ime)')
    expect(columnCall, '群聊竖屏键盘可见时 12dp 抬升，且私聊叠加（suppressDialog）时不抬').toContain('if (imeBottomPx > 0 && !suppressDialog) Modifier.padding(bottom = PIXEL_CHAT_IME_LIFT_DP) else Modifier')
    // 宽屏分支不 consume（右列浮层走系统平移即可）
    const dialogAt = src.indexOf('val dialog: @Composable (Modifier) -> Unit')
    const wide = blockAfter(src, src.indexOf('if (wide) {', dialogAt), 'if (wide) {')
    expect(wide, '宽屏分支不加 consume').not.toContain('consumeWindowInsets')
    // 全文件恰好两处代码级 consume；条件抬升两种形状各一处：私聊 overlay 只把贴底对话框上移（offset，键盘可见即抬；
    // fix-android-pixel-chat-ime-move-only，不缩场景高度）+ 群聊竖屏用外层 Column 的底部 padding（私聊叠加时不抬）（fix-android-pixel-chat-ime-send-clearance，铁匠 R1 M1）
    expect(count(src, '.consumeWindowInsets(WindowInsets.ime)'), 'consume 只在私聊 overlay 与群聊竖屏各一处').toBe(2)
    expect(count(src, 'if (imeBottomPx > 0) Modifier.offset(y = -PIXEL_CHAT_IME_LIFT_DP) else Modifier'), '私聊形状的条件 12dp 抬升恰一处（offset，只移动对话框）').toBe(1)
    expect(count(src, 'if (imeBottomPx > 0 && !suppressDialog) Modifier.padding(bottom = PIXEL_CHAT_IME_LIFT_DP) else Modifier'), '房间形状（含 !suppressDialog）的条件 12dp 抬升恰一处').toBe(1)
    expect(src, 'import 齐全').toContain('import androidx.compose.foundation.layout.consumeWindowInsets')
    expect(src, 'import 齐全').toContain('import androidx.compose.foundation.layout.WindowInsets')
    expect(src, 'import 齐全').toContain('import androidx.compose.foundation.layout.ime')
  })

  it('private-chat-title-hearts-row2：私聊第 1 行只留标题（weight/单行省略）+ 收起 + 返回（≥48dp），心数移到第 2 行 Spacer(weight) 之后行尾；分段/旁路仍 ≥48dp', () => {
    const src = read(paths.panel)
    const row1 = callBody(src, src.indexOf('Row(', src.indexOf('// 第 1 行：标题（单行省略）+ 收起聊天 + 返回')), 'Row(')
    expect(row1, '第 1 行不再放心数').not.toContain('FriendshipHearts')
    expect(row1, '标题占满剩余宽度').toContain('modifier = Modifier.weight(1f),')
    expect(row1, '标题单行省略').toContain('maxLines = 1,')
    expect(row1, '标题单行省略').toContain('overflow = TextOverflow.Ellipsis')
    expect(row1, '收起聊天仍在第 1 行').toContain('onClick = onToggleCollapsed,')
    expect(row1, '返回仍在第 1 行').toContain('onClick = onBack,')
    expect(count(row1, '.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)'), '收起 / 返回都不小于 48dp').toBe(2)
    const row2 = callBody(src, src.indexOf('Row(', src.indexOf('// 第 2 行：分段 + 旁路')), 'Row(')
    expect(row2, '心数移到第 2 行').toContain('FriendshipHearts(state = friendship)')
    expect(row2, '仍只对 Bot 私聊且账本可用时显示').toContain('if (friendship != null) {')
    const partsAt = row2.indexOf('Text(tr("分段", "Parts"))')
    const sideAt = row2.indexOf('Text(tr("旁路", "Side"))')
    const spacerAt = row2.indexOf('Spacer(Modifier.weight(1f))')
    const heartsAt = row2.indexOf('FriendshipHearts(state = friendship)')
    expect(partsAt, '分段按钮').toBeGreaterThan(-1)
    expect(sideAt, '旁路按钮').toBeGreaterThan(-1)
    expect(spacerAt, 'Spacer(weight) 把心数推到行尾').toBeGreaterThan(sideAt)
    expect(heartsAt, '心数在 Spacer 之后（行尾）').toBeGreaterThan(spacerAt)
    expect(count(row2, '.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)'), '分段 / 旁路都不小于 48dp').toBe(2)
    expect(src, 'Spacer import').toContain('import androidx.compose.foundation.layout.Spacer')
    // 心数只在第 2 行出现一次
    expect(count(src, 'FriendshipHearts('), 'FriendshipHearts 只在标题区第 2 行一处').toBe(1)
  })

  it('pending-dock-cap：DockArea 新增 maxHeightCap，在 120dp 下限之后 minOf（下限让位给 cap）；两页用 BoxWithConstraints 传 minOf(maxHeight*0.45f,(maxHeight-96.dp).coerceAtLeast(0.dp))', () => {
    const fn = funBody(read(paths.dock), 'fun DockArea(')
    expect(fn, '可选参数，缺省不改既有调用').toContain('maxHeightCap: Dp? = null,')
    expect(fn, '默认上限仍先按可用高度一半并钳 120dp 下限').toContain('val defaultMaxHeight = with(density) { (availablePx * 0.5f).coerceAtLeast(120.dp.toPx()).toDp() }')
    const defaultAt = fn.indexOf('val defaultMaxHeight = with(density) { (availablePx * 0.5f).coerceAtLeast(120.dp.toPx()).toDp() }')
    const capAt = fn.indexOf('val cappedMaxHeight = if (maxHeightCap != null) minOf(defaultMaxHeight, maxHeightCap) else defaultMaxHeight')
    expect(capAt, 'cap 在 120dp 下限之后再取小（下限让位给 cap）').toBeGreaterThan(defaultAt)
    // 焦点在卡内时上限再保底 120dp（fix-android-pixel-chat-followups）；没有焦点时就是 cappedMaxHeight
    const focusAt = fn.indexOf('val maxHeight = if (cardFocused && maxHeightCap != null) cappedMaxHeight.coerceAtLeast(120.dp) else cappedMaxHeight')
    expect(focusAt, '焦点保底在取 cap 之后').toBeGreaterThan(capAt)
    expect(fn.indexOf('Modifier.heightIn(max = maxHeight)'), '限高仍用合并后的 maxHeight').toBeGreaterThan(focusAt)
    expect(fn, '不再单独用 defaultMaxHeight 限高').not.toContain('heightIn(max = defaultMaxHeight)')
    for (const [name, path] of [['BotChatPage', paths.botPage], ['RoomChatPage', paths.roomPage]] as const) {
      const page = read(path)
      expect(page, `${name}：导入 BoxWithConstraints`).toContain('import androidx.compose.foundation.layout.BoxWithConstraints')
      const callAt = page.indexOf('DockArea(')
      expect(callAt, `${name}：调用 DockArea`).toBeGreaterThan(-1)
      // DockArea 没有尾随 lambda，只取参数表
      const call = matching(page, callAt + 'DockArea('.length - 1, '(', ')')
      expect(call, `${name}：按容器高度传 cap`).toContain('maxHeightCap = minOf(maxHeight * 0.45f, (maxHeight - 96.dp).coerceAtLeast(0.dp)),')
      const bwcAt = page.lastIndexOf('BoxWithConstraints(', callAt)
      expect(bwcAt, `${name}：DockArea 在 BoxWithConstraints 内`).toBeGreaterThan(-1)
      expect(callBody(page, bwcAt, 'BoxWithConstraints('), `${name}：BoxWithConstraints 块包住 DockArea`).toContain('DockArea(')
      expect(page.slice(bwcAt + 'BoxWithConstraints('.length, callAt), `${name}：中间不夹另一个 BoxWithConstraints`).not.toContain('BoxWithConstraints(')
    }
  })

  it('composer-contrast：ChatComposer 不用 AppColors 的 inkMuted/subtleFill/cardBorder；占位与禁用箭头 onSurfaceVariant、禁用圆底 onSurface@0.08、边框 outline、加号底 onSurface@0.08；两组主题 WCAG 实算达标', () => {
    const src = read(paths.composer)
    expect(src, '不再引用 AppColors 的三个低对比槽位').not.toMatch(/colors\.(inkMuted|subtleFill|cardBorder)/)
    expect(src, 'AppColors 局部变量已删').not.toContain('val colors = AppColors()')
    expect(src, 'AppColors import 已删').not.toContain('import work.keepwriting.dshanywhere.ui.theme.AppColors')
    // 占位
    const placeholder = blockAfter(src, src.indexOf('if (value.isEmpty()) {'), 'if (value.isEmpty()) {')
    expect(placeholder, '占位文字用 onSurfaceVariant').toContain('color = MaterialTheme.colorScheme.onSurfaceVariant')
    // 禁用发送钮（调用处在 `enabled = canSend,` 之前；文件后面的 private fun 定义不算）
    const canSendAt = src.indexOf('enabled = canSend,')
    expect(canSendAt, '发送钮调用处').toBeGreaterThan(-1)
    const send = callBody(src, src.lastIndexOf('ComposerRoundActionButton(', canSendAt), 'ComposerRoundActionButton(')
    expect(send, '禁用圆底用 onSurface alpha 0.08').toContain('containerColor = if (canSend) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)')
    expect(send, '禁用箭头用 onSurfaceVariant').toContain('contentColor = if (canSend) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant')
    // 边框 / 加号底
    expect(src, '卡片边框用 outline').toContain('border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),')
    expect(src, '加号底用 onSurface alpha 0.08').toContain('.background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))')
    // 零硬编码 Color（既有 import 允许留着；不新增 Color(0x…) 字面量）
    expect(count(src, 'Color(0x'), '不新增硬编码色值').toBe(0)
    // 两组主题实算：占位 ≥ 4.5:1，禁用箭头（onSurfaceVariant on onSurface@0.08 底）≥ 3:1
    for (const g of themeGroups()) {
      for (const bg of g.bgs) {
        const placeholderRatio = contrast(g.fg, bg)
        const arrowBg = blend(g.onSurface, bg, 0.08)
        const arrowRatio = contrast(g.fg, arrowBg)
        expect(placeholderRatio, `${g.name} 占位 ${g.fg} on ${bg}`).toBeGreaterThanOrEqual(4.5)
        expect(arrowRatio, `${g.name} 禁用箭头 ${g.fg} on ${arrowBg}`).toBeGreaterThanOrEqual(3)
      }
    }
  })

  it('topbar-more-i18n：ShellTopBar 三处更多菜单文案改 tr()（三个菜单分支共 9 处），不再含 main_refresh/main_open_settings/connection_details_open；其它 stringResource 不动', () => {
    const src = read(paths.topbar)
    expect(src, '三条 R.string 引用一个不剩').not.toMatch(/R\.string\.(main_refresh|main_open_settings|connection_details_open)/)
    expect(count(src, 'Text(tr("刷新", "Refresh"))'), '刷新：三个菜单分支各一处').toBe(3)
    expect(count(src, 'Text(tr("设置", "Settings"))'), '设置：三个菜单分支各一处').toBe(3)
    expect(count(src, 'Text(tr("连接详情", "Connection details"))'), '连接详情：三个菜单分支各一处').toBe(3)
    // 范围外：StatusPill / 版本警告等其它 stringResource 保留
    expect(src, '其它 stringResource 不在本次范围').toMatch(/R\.string\./)
  })
})

// @vitest-environment node
// fix-android-pixel-chat-ime-send-clearance：像素聊天（私聊 / 群聊）竖屏外层 Column 的源码结构回归。
// 键盘弹起时系统整窗平移只对齐焦点输入框底，同排发送 / 附件按钮底比输入框底低约 19–29px；两处竖屏 Column 保留 consumeWindowInsets(WindowInsets.ime)、
// 不加 imePadding（会叠在系统平移上），键盘可见时只补 PIXEL_CHAT_IME_LIFT_DP（12dp）抬升——
// 私聊层只把贴底对话框上移（offset，不缩场景高度；fix-android-pixel-chat-ime-move-only），房间层用外层 Column 的底部 padding；
// 房间视图在私聊叠在它上面（suppressDialog=true）时不抬——两层各抬 12dp 会在场景与私聊对话框之间露出 32px 空带（铁匠 R1 M1）。
// 只读 Kotlin 源码文本，不编译；像素级效果由模拟器实测验收。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const screen = join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere/PixelOfficeScreen.kt')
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

/** 函数全文：signature 以函数名后的 `(` 结尾（文件中唯一）。 */
function funBody(src: string, signature: string): string {
  const start = src.indexOf(signature)
  expect(start, `missing ${signature}`).toBeGreaterThanOrEqual(0)
  expect(src.indexOf(signature, start + 1), `${signature} 必须唯一`).toBe(-1)
  const params = matching(src, start + signature.length - 1, '(', ')')
  const open = start + signature.length - 1 + params.length + src.slice(start + signature.length - 1 + params.length).indexOf('{')
  return src.slice(start, open) + matching(src, open, '{', '}')
}

const CONSTANT = 'private val PIXEL_CHAT_IME_LIFT_DP = 12.dp'
const READ_IME = 'val imeBottomPx = WindowInsets.ime.getBottom(LocalDensity.current)'
const CONSUME = '.consumeWindowInsets(WindowInsets.ime)'
// 私聊 overlay：它是最上层，键盘可见即抬；只移动对话框（offset），外层 Column 不垫 padding——padding 会缩小场景 Box 的高度，
// 背后场景的像素块整数倍从 6 掉到 5（fix-android-pixel-chat-ime-move-only）
const LIFT_PRIVATE = '.then(if (imeBottomPx > 0) Modifier.offset(y = -PIXEL_CHAT_IME_LIFT_DP) else Modifier)'
// 旧形状：私聊层的外层 Column 用 padding 抬升——不得再出现
const LIFT_PRIVATE_OLD = 'padding(bottom = PIXEL_CHAT_IME_LIFT_DP)'
// 房间视图：私聊叠在它上面（suppressDialog=true）时不抬，防两层各抬 12dp 露出 32px 空带
const LIFT_ROOM = '.then(if (imeBottomPx > 0 && !suppressDialog) Modifier.padding(bottom = PIXEL_CHAT_IME_LIFT_DP) else Modifier)'
// 函数签名 → 该函数竖屏外层 Column 应有的抬升形状
const FUNCTIONS = [
  ['private fun ColumnScope.PixelBotChatOverlay(', LIFT_PRIVATE],
  ['private fun ColumnScope.PixelRoomView(', LIFT_ROOM],
] as const

describe('安卓像素聊天键盘弹起时发送键下缘离开键盘（fix-android-pixel-chat-ime-send-clearance）', () => {
  it('pixel-chat-ime-lift：两处竖屏外层 Column 保留 consume、不加 imePadding，键盘可见时只补 12dp 抬升（私聊层只 offset 对话框、房间层 padding 且在私聊叠加时不抬）；宽屏分支不动', () => {
    const src = read(screen)
    // 常量（12dp = 31.5px @420dpi，覆盖按钮底比输入框底低的 19–29px）
    expect(src, '抬升常量').toContain(CONSTANT)
    expect(count(src, CONSTANT), '抬升常量只定义一次').toBe(1)
    // 全文件恰两处：读键盘高度 + consume；条件抬升两种形状各恰一处（私聊 / 房间）
    expect(count(src, READ_IME), '读键盘高度恰两处（私聊 overlay + 群聊）').toBe(2)
    expect(count(src, LIFT_PRIVATE), '私聊形状的条件抬升恰一处').toBe(1)
    expect(count(src, LIFT_ROOM), '房间形状（含 !suppressDialog）的条件抬升恰一处').toBe(1)
    expect(count(src, CONSUME), 'consumeWindowInsets(WindowInsets.ime) 恰两处').toBe(2)
    expect(src, '不加 imePadding（会叠在系统整窗平移上）').not.toContain('imePadding(')
    expect(src, 'import 齐全').toContain('import androidx.compose.ui.platform.LocalDensity')
    // 两处各自落在私聊 overlay 与群聊视图的函数体里，各恰一处，形状不得互换
    for (const [signature, lift] of FUNCTIONS) {
      const body = funBody(src, signature)
      const other = lift === LIFT_PRIVATE ? LIFT_ROOM : LIFT_PRIVATE
      expect(count(body, READ_IME), `${signature} 读键盘高度恰一处`).toBe(1)
      expect(count(body, lift), `${signature} 条件抬升恰一处（形状见 LIFT 常量）`).toBe(1)
      expect(body, `${signature} 不得出现另一种抬升形状`).not.toContain(other)
      expect(count(body, CONSUME), `${signature} consume 恰一处`).toBe(1)
      // 键盘高度在外层 Column 之前声明：getBottom 读的是原始 insets 值、不受 consume 影响（consume 只是不让子树的 imePadding 修饰符再垫）；
      // 这里锁「先读、再在外层 Column 的修饰符里用」的结构，防读取被挪进子树
      expect(body.indexOf(READ_IME), `${signature} 先读键盘高度`).toBeLessThan(body.indexOf(CONSUME))
      // 宽屏分支（右列浮层靠系统平移）不动：if (wide) 块里没有抬升常量与键盘读取
      const wideAt = body.indexOf('if (wide) {')
      expect(wideAt, `${signature} 宽屏分支`).toBeGreaterThanOrEqual(0)
      const wide = matching(body, body.indexOf('{', wideAt), '{', '}')
      expect(wide, `${signature} 宽屏分支不加抬升`).not.toContain('PIXEL_CHAT_IME_LIFT_DP')
      expect(wide, `${signature} 宽屏分支不读键盘高度`).not.toContain('WindowInsets.ime.getBottom')
      // 竖屏分支（else）里：抬升只在键盘可见（> 0）时生效（私聊层以 offset 加在对话框上、房间层垫在外层 Column 上）；房间层再加 !suppressDialog
      const elseAt = body.lastIndexOf('} else {')
      expect(elseAt, `${signature} 竖屏分支`).toBeGreaterThan(wideAt)
      const portrait = body.slice(elseAt)
      expect(portrait, `${signature} 竖屏分支含抬升`).toContain(lift)
      expect(portrait, `${signature} 抬升以键盘可见为条件`).toContain('if (imeBottomPx > 0')
    }
    // 房间视图的抬升条件含 !suppressDialog（私聊叠加时不抬）；私聊 overlay 的条件不带它（自己就是最上层）
    expect(count(src, '!suppressDialog) Modifier.padding(bottom = PIXEL_CHAT_IME_LIFT_DP)'), '房间抬升条件含 !suppressDialog 恰一处').toBe(1)
    // fix-android-pixel-chat-ime-move-only：私聊 overlay 函数体不得再用 padding 抬升（会缩小场景高度）；
    // 全文件带底部 padding 的抬升只剩房间层那一处，offset 抬升只有私聊那一处
    const overlayBody = funBody(src, 'private fun ColumnScope.PixelBotChatOverlay(')
    expect(overlayBody, '私聊 overlay 函数体不得再含 padding(bottom = PIXEL_CHAT_IME_LIFT_DP)').not.toContain(LIFT_PRIVATE_OLD)
    expect(count(src, `Modifier.${LIFT_PRIVATE_OLD}`), '全文件 Modifier.padding(bottom = PIXEL_CHAT_IME_LIFT_DP) 恰一处（房间层）').toBe(1)
    expect(count(src, 'Modifier.offset(y = -PIXEL_CHAT_IME_LIFT_DP)'), '全文件 Modifier.offset(y = -PIXEL_CHAT_IME_LIFT_DP) 恰一处（私聊层）').toBe(1)
  })
})

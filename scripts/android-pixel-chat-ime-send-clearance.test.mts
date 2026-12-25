// @vitest-environment node
// fix-android-pixel-chat-ime-send-clearance：像素聊天（私聊 / 群聊）竖屏外层 Column 的源码结构回归。
// 键盘弹起时系统整窗平移只对齐焦点输入框底，同排发送 / 附件按钮底比输入框底低约 19–29px；两处竖屏 Column 保留 consumeWindowInsets(WindowInsets.ime)、
// 不加 imePadding（会叠在系统平移上），键盘可见时只补 PIXEL_CHAT_IME_LIFT_DP（12dp）底部抬升。只读 Kotlin 源码文本，不编译；像素级效果由模拟器实测验收。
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
const LIFT = '.then(if (imeBottomPx > 0) Modifier.padding(bottom = PIXEL_CHAT_IME_LIFT_DP) else Modifier)'
const FUNCTIONS = ['private fun ColumnScope.PixelBotChatOverlay(', 'private fun ColumnScope.PixelRoomView('] as const

describe('安卓像素聊天键盘弹起时发送键下缘离开键盘（fix-android-pixel-chat-ime-send-clearance）', () => {
  it('pixel-chat-ime-lift：两处竖屏外层 Column 保留 consume、不加 imePadding，键盘可见时只补 12dp 抬升；宽屏分支不动', () => {
    const src = read(screen)
    // 常量（12dp = 31.5px @420dpi，覆盖按钮底比输入框底低的 19–29px）
    expect(src, '抬升常量').toContain(CONSTANT)
    expect(count(src, CONSTANT), '抬升常量只定义一次').toBe(1)
    // 全文件恰两处：读父级（未被 consume）的键盘高度 + 条件抬升 + consume
    expect(count(src, READ_IME), '读键盘高度恰两处（私聊 overlay + 群聊）').toBe(2)
    expect(count(src, 'if (imeBottomPx > 0) Modifier.padding(bottom = PIXEL_CHAT_IME_LIFT_DP) else Modifier'), '条件抬升恰两处').toBe(2)
    expect(count(src, CONSUME), 'consumeWindowInsets(WindowInsets.ime) 恰两处').toBe(2)
    expect(src, '不加 imePadding（会叠在系统整窗平移上）').not.toContain('imePadding(')
    expect(src, 'import 齐全').toContain('import androidx.compose.ui.platform.LocalDensity')
    // 两处各自落在私聊 overlay 与群聊视图的函数体里，各恰一处；读取与抬升要成对出现
    for (const signature of FUNCTIONS) {
      const body = funBody(src, signature)
      expect(count(body, READ_IME), `${signature} 读键盘高度恰一处`).toBe(1)
      expect(count(body, LIFT), `${signature} 条件抬升恰一处`).toBe(1)
      expect(count(body, CONSUME), `${signature} consume 恰一处`).toBe(1)
      // 读取在 consume 之前（父级 insets 未被 consume，否则恒为 0、抬升永不生效）
      expect(body.indexOf(READ_IME), `${signature} 先读键盘高度`).toBeLessThan(body.indexOf(CONSUME))
      // 宽屏分支（右列浮层靠系统平移）不动：if (wide) 块里没有抬升常量与键盘读取
      const wideAt = body.indexOf('if (wide) {')
      expect(wideAt, `${signature} 宽屏分支`).toBeGreaterThanOrEqual(0)
      const wide = matching(body, body.indexOf('{', wideAt), '{', '}')
      expect(wide, `${signature} 宽屏分支不加抬升`).not.toContain('PIXEL_CHAT_IME_LIFT_DP')
      expect(wide, `${signature} 宽屏分支不读键盘高度`).not.toContain('WindowInsets.ime.getBottom')
      // 竖屏分支（else）里：抬升紧随 consume 之后，且只在键盘可见（> 0）时生效
      const elseAt = body.lastIndexOf('} else {')
      expect(elseAt, `${signature} 竖屏分支`).toBeGreaterThan(wideAt)
      const portrait = body.slice(elseAt)
      expect(portrait, `${signature} 竖屏分支含抬升`).toContain(LIFT)
      expect(portrait, `${signature} 抬升以键盘可见为条件`).toContain('if (imeBottomPx > 0)')
    }
  })
})

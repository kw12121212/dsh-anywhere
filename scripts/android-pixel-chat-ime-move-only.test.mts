// @vitest-environment node
// fix-android-pixel-chat-ime-move-only：像素办公室「从房间开私聊 + 键盘」时背后场景像素块整数倍从 6 掉到 5 的结构回归。
// 原因：私聊竖屏层（PixelBotChatOverlay）把 12dp 键盘抬升垫在外层 Column 的 bottom padding 上，场景 Box 拿到的高度变小，
// 场景按「整数倍缩放、放不下就降一档」的规则从 6 档降到 5 档。改法：外层 Column 不再垫 padding，只把贴底对话框上移（offset）——
// 只移动、不缩场景高度。房间视图（PixelRoomView）仍用外层 Column 的 bottom padding（私聊叠加时不抬），宽屏分支不动。
// 只读 Kotlin 源码文本，不编译；像素块倍数与发送键间隙由模拟器实测验收（evidence/emulator/）。
// 铁匠 R1 M1：animateContentSize 自带 clipToBounds，offset 必须在它之前——放进去会把对话框顶边连描边裁掉约 30px（动画开启时可复现）。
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

/** 函数全文（参数表 + 函数体）：signature 以函数名后的 `(` 结尾（文件中唯一）。 */
function funBody(src: string, signature: string): string {
  const start = src.indexOf(signature)
  expect(start, `missing ${signature}`).toBeGreaterThanOrEqual(0)
  expect(src.indexOf(signature, start + 1), `${signature} 必须唯一`).toBe(-1)
  const params = matching(src, start + signature.length - 1, '(', ')')
  const open = start + signature.length - 1 + params.length + src.slice(start + signature.length - 1 + params.length).indexOf('{')
  return src.slice(start, open) + matching(src, open, '{', '}')
}

/** 调用实参表：callAt 指向调用的函数名起点，返回从函数名起、括号配对完整的整段调用。 */
function callArgs(src: string, callAt: number, name: string): string {
  expect(src.startsWith(name, callAt), `callAt 必须指向 ${name}`).toBe(true)
  const open = src.indexOf('(', callAt + name.length - 1)
  return name + matching(src, open, '(', ')')
}

const CONSTANT = 'private val PIXEL_CHAT_IME_LIFT_DP = 12.dp'
const OFFSET = '.then(if (imeBottomPx > 0) Modifier.offset(y = -PIXEL_CHAT_IME_LIFT_DP) else Modifier)'
const ROOM_PADDING = '.then(if (imeBottomPx > 0 && !suppressDialog) Modifier.padding(bottom = PIXEL_CHAT_IME_LIFT_DP) else Modifier)'
const HEIGHT = '.height(if (collapsed) ROOM_DIALOG_HANDLE_DP.dp else (screenHeightDp * ROOM_DIALOG_COMPACT_HEIGHT_FRACTION).dp)'
const SCENE_BOX = 'Box(modifier = Modifier.weight(1f).fillMaxWidth()) {'

describe('安卓像素私聊键盘抬升只移动对话框、不缩场景高度（fix-android-pixel-chat-ime-move-only）', () => {
  it('ime-move-only-private-overlay：私聊键盘抬升只移动对话框，外层 Column 不缩场景高度；房间层保持 padding', () => {
    const src = read(screen)
    const overlay = funBody(src, 'private fun ColumnScope.PixelBotChatOverlay(')
    const wideAt = overlay.indexOf('if (wide) {')
    expect(wideAt, '叠加层按宽 / 竖屏分支').toBeGreaterThanOrEqual(0)
    const portraitBranch = matching(overlay, overlay.indexOf('{', overlay.indexOf('} else {', wideAt)), '{', '}')

    // 竖屏外层 Column：只铺满 + consume，不垫 padding、不用 offset——场景 Box 拿到的高度不因键盘而变
    const outerColumn = callArgs(portraitBranch, portraitBranch.indexOf('Column('), 'Column(')
    expect(outerColumn, '竖屏外层 Column 铺满').toContain('.fillMaxSize()')
    expect(outerColumn, '竖屏外层 Column 保留 consumeWindowInsets(WindowInsets.ime)').toContain('.consumeWindowInsets(WindowInsets.ime)')
    expect(outerColumn, '外层 Column 不出现抬升常量（不缩场景高度）').not.toContain('PIXEL_CHAT_IME_LIFT_DP')
    expect(outerColumn, '外层 Column 不用 offset 抬升').not.toContain('Modifier.offset(')
    expect(outerColumn, '外层 Column 不垫 padding').not.toContain('padding(')
    // 场景 Box 仍在：占外层 Column 的剩余高度
    expect(portraitBranch, '场景 Box 仍占剩余高度').toContain(SCENE_BOX)

    // 抬升挪到贴底对话框的修饰符链上：offset 在 .fillMaxWidth() 之后、animateContentSize 之前（不得在它或定高之后）。
    // animateContentSize 自带 clipToBounds：offset 放在它里面，对话框上移而裁剪框不动，键盘弹起后顶边约 30px 连同描边被裁掉（铁匠 R1 M1）
    const dialogAt = portraitBranch.indexOf('dialog(')
    expect(dialogAt, '竖屏分支有贴底对话框').toBeGreaterThanOrEqual(0)
    const dialogCall = callArgs(portraitBranch, dialogAt, 'dialog(')
    const fillAt = dialogCall.indexOf('.fillMaxWidth()')
    const animAt = dialogCall.indexOf('animateContentSize')
    const heightAt = dialogCall.indexOf(HEIGHT)
    const offsetAt = dialogCall.indexOf(OFFSET)
    expect(fillAt, '对话框铺满宽度').toBeGreaterThanOrEqual(0)
    expect(animAt, '对话框修饰符含高度过渡 animateContentSize（减少动态效果时不加）').toBeGreaterThanOrEqual(0)
    expect(heightAt, '对话框仍按屏高定高').toBeGreaterThanOrEqual(0)
    expect(offsetAt, '对话框修饰符含条件 offset 抬升').toBeGreaterThanOrEqual(0)
    expect(count(dialogCall, OFFSET), '条件 offset 抬升在对话框链里恰一处').toBe(1)
    expect(offsetAt, 'offset 在 .fillMaxWidth() 之后').toBeGreaterThan(fillAt)
    expect(offsetAt, 'offset 在 animateContentSize 之前（放在它里面会裁掉对话框顶边，铁匠 R1 M1）').toBeLessThan(animAt)
    expect(offsetAt, 'offset 在 height 之前').toBeLessThan(heightAt)
    expect(heightAt, '定高仍在 animateContentSize 之后').toBeGreaterThan(animAt)
    expect(dialogCall, '对话框不垫 padding 抬升').not.toContain('padding(bottom = PIXEL_CHAT_IME_LIFT_DP)')

    // 全文件：常量与两种抬升形状各恰一处；带底部 padding 的抬升只出现在房间视图里
    expect(count(src, CONSTANT), '抬升常量只定义一次').toBe(1)
    expect(count(src, 'Modifier.offset(y = -PIXEL_CHAT_IME_LIFT_DP)'), 'Modifier.offset(y = -PIXEL_CHAT_IME_LIFT_DP) 恰一处').toBe(1)
    expect(count(src, 'Modifier.padding(bottom = PIXEL_CHAT_IME_LIFT_DP)'), 'Modifier.padding(bottom = PIXEL_CHAT_IME_LIFT_DP) 恰一处').toBe(1)
    const room = funBody(src, 'private fun ColumnScope.PixelRoomView(')
    expect(count(room, 'Modifier.padding(bottom = PIXEL_CHAT_IME_LIFT_DP)'), '带底部 padding 的抬升只出现在 PixelRoomView 里').toBe(1)
    expect(room, '房间层的抬升条件含 !suppressDialog（私聊叠加时不抬）').toContain(ROOM_PADDING)
    expect(room, '房间层不用 offset 抬升').not.toContain('Modifier.offset(y = -PIXEL_CHAT_IME_LIFT_DP)')
    expect(src, '旧形状（无条件 !suppressDialog 的私聊 padding 抬升）不得残留').not.toContain('if (imeBottomPx > 0) Modifier.padding(bottom = PIXEL_CHAT_IME_LIFT_DP)')
    expect(src, 'import offset').toContain('import androidx.compose.foundation.layout.offset')
    expect(src, '不加 imePadding（会叠在系统整窗平移上）').not.toContain('imePadding(')
  })
})

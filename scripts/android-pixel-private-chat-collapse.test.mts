// 安卓像素办公室私聊可收起对话框的结构断言（fix-android-pixel-private-chat-collapse）：
// 私聊 PixelBotChatView 此前是全屏整页、只有「返回」；群聊建筑内部已有可收起的 PixelRoomDialog
// （48dp 把手、隐藏不卸载、按 roomId 记忆）。本变更把私聊改成同款：私聊打开时保留农场 / 小镇 / 房间背景，
// 在内容区按 PixelChatPolicy.layoutModeForWidthDp 叠加可收起的私聊对话框（宽屏右侧浮层列、竖屏贴底）；
// 标题区紧凑双行（标题 + 心数 + 收起聊天 + 返回 / 分段 + 旁路），可点控件不小于 48dp 并带双语可读名；
// 收起时主体只隐藏不卸载并清焦点，只剩把手；收起状态按 botId 存本机，主动打开私聊清除该 Bot 的记录；
// 背景为房间时房间自己的对话框、审批浮层与把手让位（suppressDialog），进入私聊不再覆写房间的收起记录；
// 返回键在旁路未打开时（含收起态）直接关闭私聊。
// 实现评审返工（t3）：收起回调先算 next，状态赋值与落盘用同一个 next（private-chat-toggle-next）；
// 竖屏叠加层的外层 Column 用 consumeWindowInsets(WindowInsets.ime) 声明键盘 insets 已处理、不自行 imePadding，
// 键盘可见时只把贴底对话框上移 12dp（offset，不缩场景高度；private-chat-ime-padding；
// fix-android-pixel-chat-ime-send-clearance 最小适配 → fix-android-pixel-chat-ime-move-only 改为只移动）；
// 主动进入房间的入口统一走 openPixelRoom 并同时关掉私聊（private-chat-nav-closes-dialog）。
// Android :app 没有 Compose 单测环境，本测试按项目既有 scripts/*.test.mts 做法锁定端侧结构契约；
// 布局层叠、焦点与返回、把手观感仍需真机验收。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const appDir = join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere')
const chatPanel = join(appDir, 'PixelChatPanel.kt')
const officeScreen = join(appDir, 'PixelOfficeScreen.kt')
const prefsStore = join(appDir, 'PhonePrefsStore.kt')
const roomDialog = join(appDir, 'PixelRoomDialog.kt')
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

/**
 * 函数全文（参数表 + 函数体）：signature 以函数名后的 `(` 结尾（文件中唯一）。先配对参数表，再取其后第一个 `{` 起的函数体——
 * 参数默认值里的 `= {}` 不会被误认成函数体开头。
 */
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

/** 从 from 起（含）找第一个以 prefix 开头、随后第一个 `{` 的块（lambda 或尾随 lambda）。 */
function blockAfter(src: string, from: number, prefix: string): string {
  const at = src.indexOf(prefix, from)
  expect(at, `missing ${prefix.trim()} after ${from}`).toBeGreaterThanOrEqual(0)
  const open = src.indexOf('{', at)
  return matching(src, open, '{', '}')
}

/** 取 nextNeedle 之前的区段（从 from 起）。 */
function until(src: string, from: number, nextNeedle: string): string {
  const end = src.indexOf(nextNeedle, from)
  expect(end, `missing ${nextNeedle} after ${from}`).toBeGreaterThan(from)
  return src.slice(from, end)
}

describe('安卓像素私聊可收起对话框（fix-android-pixel-private-chat-collapse）', () => {
  it('PixelBotChatView 支持收起：标题区紧凑双行，可点控件不小于 48dp，收起 / 展开带双语可读名且带 Bot 名', () => {
    const src = read(chatPanel)
    const body = funBody(src, 'fun PixelBotChatView(')
    expect(body, '必须接收收起状态').toContain('collapsed: Boolean = false')
    expect(body, '必须接收收起 / 展开回调').toContain('onToggleCollapsed: () -> Unit')

    // 标题区：从 Surface 起到聊天主体之前，恰好两行
    const headerAt = body.indexOf('Surface(tonalElevation = 1.dp) {')
    expect(headerAt, '标题区必须保留 Surface').toBeGreaterThanOrEqual(0)
    const header = until(body, headerAt, 'Box(modifier = Modifier.weight(1f).fillMaxWidth())')
    expect(count(header, 'Row('), '标题区必须是紧凑双行').toBe(2)
    const row2 = header.indexOf('Row(', header.indexOf('Row(') + 1)
    const row1 = header.slice(0, row2)
    // 第 1 行：标题（单行省略）+ 收起聊天 + 返回（心数已移到第 2 行行尾，fix-android-pixel-chat-ime-and-layout；由 private-chat-title-hearts-row2 断言）
    const title = row1.indexOf('tr("私聊：$botName", "Chat: $botName")')
    const collapseBtn = row1.indexOf('Text(tr("收起聊天", "Collapse chat"))')
    const backBtn = row1.indexOf('Text(tr("返回", "Back"))')
    expect(title, '第 1 行必须有私聊标题').toBeGreaterThanOrEqual(0)
    expect(row1, '第 1 行不再显示心数').not.toContain('FriendshipHearts(')
    expect(collapseBtn, '第 1 行必须有「收起聊天」').toBeGreaterThan(title)
    expect(backBtn, '第 1 行必须有「返回」').toBeGreaterThan(collapseBtn)
    const titleCall = until(row1, title, 'TextButton(')
    expect(titleCall, '标题占满剩余宽度').toContain('modifier = Modifier.weight(1f)')
    expect(titleCall, '标题单行').toContain('maxLines = 1')
    expect(titleCall, '标题超长省略').toContain('TextOverflow.Ellipsis')
    // 第 2 行：分段 + 旁路
    const row2Text = header.slice(row2)
    const parts = row2Text.indexOf('Text(tr("分段", "Parts"))')
    const side = row2Text.indexOf('Text(tr("旁路", "Side"))')
    expect(parts, '第 2 行必须有「分段」').toBeGreaterThanOrEqual(0)
    expect(side, '第 2 行必须有「旁路」').toBeGreaterThan(parts)
    // 可点控件都不小于 48dp：标题区每个 TextButton 都带 defaultMinSize 48dp
    const buttons = count(header, 'TextButton(')
    expect(buttons, '标题区四个操作按钮').toBe(4)
    expect(count(header, '.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)'), '每个按钮触控区不小于 48dp').toBe(buttons)
    // 收起按钮：触发切换回调，可读名带 Bot 名
    const collapseButton = until(row1, row1.lastIndexOf('TextButton(', collapseBtn), 'Text(tr("收起聊天"')
    expect(collapseButton, '收起按钮触发切换回调').toContain('onClick = onToggleCollapsed')
    expect(collapseButton, '收起按钮必须挂 collapseLabel 可读名').toContain('.semantics { contentDescription = collapseLabel }')
    expect(body, '收起可读名带 Bot 名').toContain('val collapseLabel = tr("收起聊天：$botName", "Collapse chat: $botName")')
  })

  it('收起后主体只隐藏不卸载（paneHidden）并清焦点，只剩不小于 48dp 的把手（可读名带 Bot 名），点击展开', () => {
    const src = read(chatPanel)
    expect(read(roomDialog), '隐藏不卸载的机制沿用房间对话框的 paneHidden')
      .toContain('internal fun Modifier.paneHidden(hidden: Boolean): Modifier')
    const body = funBody(src, 'fun PixelBotChatView(')
    expect(body, '对话框主体收起时必须用 paneHidden 隐藏').toContain('Modifier.fillMaxSize().paneHidden(collapsed).pixelPanel()')
    expect(body, '聊天面板不得按收起状态卸载').not.toContain('if (!collapsed)')
    expect(body, '收起时必须清输入焦点').toContain('LaunchedEffect(collapsed) {')
    expect(body, '收起时必须清输入焦点').toContain('focusManager.clearFocus()')
    // 把手
    const handleAt = body.indexOf('if (collapsed) {')
    expect(handleAt, '收起后必须显示把手').toBeGreaterThanOrEqual(0)
    const handle = matching(body, body.indexOf('{', handleAt), '{', '}')
    expect(handle, '把手触控区不小于 48dp（沿用房间把手常量）')
      .toContain('.defaultMinSize(minWidth = ROOM_DIALOG_HANDLE_DP.dp, minHeight = ROOM_DIALOG_HANDLE_DP.dp)')
    expect(handle, '把手可点击展开').toContain('.clickable(onClickLabel = expandLabel) { onToggleCollapsed() }')
    expect(handle, '把手可读名带 Bot 名').toContain('.semantics { contentDescription = expandLabel }')
    expect(body, '展开可读名带 Bot 名').toContain('val expandLabel = tr("展开聊天：$botName", "Expand chat: $botName")')
    expect(body, '把手视觉文案可由调用方给定（宽屏紧凑、竖屏可带 Bot 名）').toContain('handleLabel: String = tr("聊天", "Chat")')
    expect(handle, '把手显示给定的视觉文案').toContain('text = handleLabel')
    expect(body, '把手盖在隐藏的主体之上：主体与把手同在一个容器').toContain('Box(modifier = modifier) {')
  })

  it('返回键：旁路未打开时（含收起态）直接关闭私聊；旁路打开时让位给旁路', () => {
    const src = read(chatPanel)
    const body = funBody(src, 'fun PixelBotChatView(')
    expect(body, '必须带返回处理').toContain('BackHandler(')
    expect(body, '旁路打开时不接管返回键').toContain('BackHandler(enabled = !showSidePanel) { onBack() }')
    expect(body, '不得无条件接管返回键').not.toMatch(/BackHandler\(\) \{|BackHandler\(enabled = true\)/)
    expect(src, '导入 BackHandler').toContain('import androidx.activity.compose.BackHandler')
  })

  it('PixelOfficeScreen：私聊打开时不再整页替换，背景照常渲染并按宽 / 竖屏叠加私聊对话框', () => {
    const src = read(officeScreen)
    expect(src, '私聊不再整页替换主内容').not.toMatch(/else if \(botChatId != null\)/)
    const overlay = funBody(src, 'private fun ColumnScope.PixelBotChatOverlay(')
    expect(overlay, '内容区最外层用 BoxWithConstraints').toContain('BoxWithConstraints(modifier = Modifier.weight(1f).fillMaxWidth())')
    expect(overlay, '列宽沿用房间对话框的宽度函数').toContain('roomDialogWidthDp(maxWidth.value.toInt())')
    expect(overlay, '宽屏对话框是贴右的浮层列').toContain('.align(Alignment.TopEnd)')
    expect(overlay, '宽屏上下各留 8dp').toContain('.padding(top = 8.dp, bottom = 8.dp)')
    expect(overlay, '宽屏收起后收成把手宽').toContain('.width(if (collapsed) ROOM_DIALOG_HANDLE_DP.dp else dialogWidthDp.dp)')
    expect(overlay, '竖屏背景占剩余高度').toContain('Box(modifier = Modifier.weight(1f).fillMaxWidth())')
    expect(overlay, '竖屏对话框贴底，高度沿用房间对话框比例，收起后只剩把手')
      .toContain('.height(if (collapsed) ROOM_DIALOG_HANDLE_DP.dp else (screenHeightDp * ROOM_DIALOG_COMPACT_HEIGHT_FRACTION).dp)')
    expect(overlay, '背景需要 ColumnScope（农场 / 小镇 / 房间视图）').toContain('background: @Composable ColumnScope.() -> Unit')
    expect(overlay, '宽屏背景拿到 ColumnScope').toContain('Column(modifier = Modifier.fillMaxSize(), content = background)')
    // 调用处：宽 / 竖屏判定沿用 PixelChatPolicy
    expect(count(src, 'PixelChatPolicy.layoutModeForWidthDp(configuration.screenWidthDp) == PixelRoomLayoutMode.WIDE_SPLIT'), '房间视图与私聊叠加层各判定一次')
      .toBeGreaterThanOrEqual(2)
    const contentAt = src.indexOf('val botChatId = activePixelBotId')
    const chatCall = callArgs(src, src.indexOf('PixelBotChatView(', contentAt), 'PixelBotChatView')
    expect(chatCall, '把收起状态传给私聊视图').toContain('collapsed = botDialogCollapsed')
    expect(chatCall, '把切换回调传给私聊视图').toContain('onToggleCollapsed = {')
    const overlayCall = callArgs(src, src.indexOf('PixelBotChatOverlay(', contentAt), 'PixelBotChatOverlay')
    expect(overlayCall, '叠加层必须画背景：私聊打开时背景照常渲染').toContain('background = background')
    // 只看 dialog lambda 之前的实参：把手宽 / 高由叠加层自己的 collapsed 决定，内层私聊视图的同名实参遮不住它（变异演练 O28）
    const overlayArgs = until(overlayCall, 0, 'dialog = { modifier ->')
    expect(overlayArgs, '叠加层自己收到收起状态').toContain('collapsed = botDialogCollapsed')
    expect(overlayCall, '叠加层的对话框就是私聊视图').toContain('dialog = { modifier ->')
    const toggle = matching(chatCall, chatCall.indexOf('{', chatCall.indexOf('onToggleCollapsed = {')), '{', '}')
    expect(toggle, '收起 / 展开写回按 botId 的本机记录，且与状态赋值用同一个 next（详见 private-chat-toggle-next）')
      .toContain('setPixelBotDialogCollapsed(botChatId, next)')
    expect(src, '收起状态按 botId 读本机记录').toContain('isPixelBotDialogCollapsed(botChatId)')
    expect(src, '读收起记录时以变化计数为键（SharedPreferences 不可观察）').toContain('remember(botChatId, botCollapseTick)')
  })

  it('PixelRoomView 新增 suppressDialog：私聊时房间对话框、审批浮层与把手都不渲染，场景不再为它们让位', () => {
    const src = read(officeScreen)
    const body = funBody(src, 'private fun ColumnScope.PixelRoomView(')
    expect(body, 'PixelRoomView 必须新增 suppressDialog 参数（缺省 false）').toContain('suppressDialog: Boolean = false')
    expect(body, '右侧列有内容的判定必须先看 suppressDialog')
      .toContain('val columnHasContent = !suppressDialog && (!collapsed || approvalCount > 0)')
    // 宽屏：对话框列；竖屏：审批浮层与对话框；场景上方的居中浮层——三处都让位
    expect(count(body, 'if (!suppressDialog)'), '宽屏对话框列、竖屏审批浮层与对话框、场景浮层三处都受 suppressDialog 守卫').toBe(3)
    const wideBranch = until(body, body.indexOf('if (wide) {'), '} else {')
    expect(wideBranch, '宽屏右侧列整列受守卫').toContain('if (!suppressDialog) {')
    expect(wideBranch, '宽屏列里的对话框仍带 weight(1f)').toContain('dialog(Modifier.weight(1f).fillMaxWidth())')
    expect(wideBranch, '场景仍在守卫之外照常铺满').toContain('scene(Modifier.fillMaxSize())')
    const portrait = until(body, body.indexOf('} else {', body.indexOf('if (wide) {')), 'objectSheet?.let')
    expect(portrait, '竖屏的审批浮层与对话框受守卫').toContain('if (!suppressDialog) {')
    expect(until(body, body.indexOf('// 场景上方的居中浮层：房间对象与成员名牌的内容'), '}'), '场景上方的居中浮层受守卫').toContain('if (!suppressDialog)')
    expect(body, '私聊打开时清掉场景浮层的打开状态（回到原视图时不带着它）').toContain('LaunchedEffect(suppressDialog) {')
    expect(body, '私聊打开时清掉场景浮层的打开状态').toContain('objectSheet = null')
    // 调用处
    const contentAt = src.indexOf('val botChatId = activePixelBotId')
    const roomCall = callArgs(src, src.indexOf('PixelRoomView(', contentAt), 'PixelRoomView')
    expect(roomCall, '私聊打开时给房间视图传 suppressDialog = true').toContain('suppressDialog = botChatId != null')
  })

  it('统一 openPixelBot(id) 覆盖全部 5 处入口并清除该 Bot 的收起记录；进入私聊不再覆写房间的收起记录', () => {
    const src = read(officeScreen)
    const defAt = src.indexOf('val openPixelBot: (String) -> Unit =')
    expect(defAt, '必须抽出统一的 openPixelBot').toBeGreaterThanOrEqual(0)
    const def = blockAfter(src, defAt, '= { botId ->')
    expect(def, '打开私聊先清除该 Bot 的收起记录').toContain('setPixelBotDialogCollapsed(botId, false)')
    expect(def, '再置为当前私聊').toContain('activePixelBotId = botId')
    // 5 处入口 + 1 处定义
    expect(count(src, 'openPixelBot'), 'openPixelBot 出现 6 次（1 处定义 + 5 处入口）').toBe(6)
    // ① 收件箱 / 搜索结果的目标（非房间的聊天目标）
    const inbox = blockAfter(src, src.indexOf('val openInboxTarget: (TeamInbox.Target) -> Unit ='), '= { target ->')
    expect(inbox, '收件箱 / 搜索结果的 Bot 目标走 openPixelBot').toContain('openPixelBot(target.targetId)')
    expect(inbox, '不再直接赋值').not.toContain('activePixelBotId = target.targetId')
    // ② 私聊内切换 Bot
    const contentAt = src.indexOf('val botChatId = activePixelBotId')
    const chatCall = callArgs(src, src.indexOf('PixelBotChatView(', contentAt), 'PixelBotChatView')
    expect(chatCall, '私聊内 onOpenBot 走 openPixelBot').toContain('onOpenBot = openPixelBot')
    // ③ 农场 ④ 小镇 ⑤ 房间
    const farm = until(src, src.indexOf('onBackToTown = { farmOpen = false },'), 'onOpenRoomBoard')
    expect(farm, '农场入口走 openPixelBot').toContain('openPixelBot(botId)')
    const town = until(src, src.indexOf('onOpenBot = { botId ->', src.indexOf('onOpenRoomFromSearch = { floorId, roomId ->')), 'avatar = avatar')
    expect(town, '小镇 / 搜索结果入口走 openPixelBot').toContain('openPixelBot(botId)')
    const room = until(src, src.indexOf('onBackToOverview = { navLevel = PixelNavLevel.Overview },'), 'avatar = avatar,')
    expect(room, '房间入口走 openPixelBot').toContain('openPixelBot(botId)')
    expect(src, '进入私聊不再覆写房间的对话框收起记录').not.toContain('setPixelRoomDialogCollapsed(level.roomId, false)')
    // 其余地方不再直接把私聊置为某个 Bot
    const assigns = count(src, 'activePixelBotId = ')
    expect(assigns, 'activePixelBotId 只在 openPixelBot 与三处关闭（返回键 / 返回按钮 / 主动进房）里赋值').toBe(4)
  })

  it('PhonePrefsStore 新增按 botId 的私聊对话框收起记录：独立私有键、不入库不上传不进日志、带变化计数', () => {
    const src = read(prefsStore)
    expect(src, '读收起记录').toContain('fun isPixelBotDialogCollapsed(botId: String): Boolean =')
    const setter = funBody(src, 'fun setPixelBotDialogCollapsed(')
    expect(setter, '记住写 true（与房间记录同一做法）').toContain('if (collapsed) editor.putBoolean(KEY_PIXEL_BOT_DIALOG_COLLAPSED + botId, true)')
    expect(setter, '清除时删键').toContain('else editor.remove(KEY_PIXEL_BOT_DIALOG_COLLAPSED + botId)')
    expect(setter, '写入后变化计数加一').toContain('botDialogCollapseTick++')
    expect(setter, '收起记录不进日志').not.toContain('Log.')
    expect(src, '独立的键前缀，不复用房间的键').toContain('private const val KEY_PIXEL_BOT_DIALOG_COLLAPSED = "pixel_bot_dialog_collapsed."')
    expect(src, '房间键原样保留').toContain('private const val KEY_PIXEL_ROOM_DIALOG_COLLAPSED = "pixel_room_dialog_collapsed."')
    const tick = until(src, src.indexOf('var botDialogCollapseTick by mutableIntStateOf(0)'), '\n\n')
    expect(tick, '变化计数 private set').toContain('private set')
  })

  it('private-chat-toggle-next：收起回调先算 next，状态赋值与落盘用同一个 next（不得先翻状态再落盘取反的旧值）', () => {
    const src = read(officeScreen)
    const contentAt = src.indexOf('val botChatId = activePixelBotId')
    const chatCall = callArgs(src, src.indexOf('PixelBotChatView(', contentAt), 'PixelBotChatView')
    const toggleAt = chatCall.indexOf('onToggleCollapsed = {')
    expect(toggleAt, '私聊视图必须收到切换回调').toBeGreaterThanOrEqual(0)
    const toggle = matching(chatCall, chatCall.indexOf('{', toggleAt), '{', '}')
    // 顺序：先算目标值 → 写状态 → 落盘（实现评审返工 B1）。写入会让变化计数加一并触发按 botId 重读，
    // 旧写法先翻状态再落盘取反的「当前值」已是旧状态，重读后回到展开、收起记录也永远存不下来。
    const nextAt = toggle.indexOf('val next = !botDialogCollapsed')
    const stateAt = toggle.indexOf('botDialogCollapsed = next')
    const persistAt = toggle.indexOf('setPixelBotDialogCollapsed(botChatId, next)')
    expect(nextAt, '回调先算目标值 next = !当前状态').toBeGreaterThanOrEqual(0)
    expect(stateAt, '状态赋值用 next，且在算完 next 之后').toBeGreaterThan(nextAt)
    expect(persistAt, '落盘用同一个 next，且在状态赋值之后').toBeGreaterThan(stateAt)
    // 落盘恰好一次、实参就是 (botChatId, next)：写成 !next / !botDialogCollapsed / true / false 都不算
    expect(toggle.match(/setPixelBotDialogCollapsed\([^)]*\)/g), '收起记录只写一次，实参为 botChatId 与 next')
      .toEqual(['setPixelBotDialogCollapsed(botChatId, next)'])
    // 状态恰好赋值一次、赋的就是 next
    expect(toggle.match(/\bbotDialogCollapsed = [^\n]+/g), '状态只赋值一次，赋的就是 next').toEqual(['botDialogCollapsed = next'])
    // 当前状态只在算 next 那一行读一次取反
    expect(count(toggle, '!botDialogCollapsed'), '不得在算完 next 之后再读一次取反的旧状态').toBe(1)
    expect(toggle, '不得残留先翻状态的旧写法').not.toContain('botDialogCollapsed = !botDialogCollapsed')
  })

  it('private-chat-ime-padding：竖屏叠加层的外层 Column 保留 consumeWindowInsets(WindowInsets.ime)、不加 imePadding，键盘可见时只把对话框上移 12dp（offset，不缩场景高度）；宽屏分支不动', () => {
    const src = read(officeScreen)
    expect(src, '导入 WindowInsets').toContain('import androidx.compose.foundation.layout.WindowInsets\n')
    expect(src, '导入 consumeWindowInsets').toContain('import androidx.compose.foundation.layout.consumeWindowInsets\n')
    expect(src, '导入 ime').toContain('import androidx.compose.foundation.layout.ime\n')
    const overlay = funBody(src, 'private fun ColumnScope.PixelBotChatOverlay(')
    const wideAt = overlay.indexOf('if (wide) {')
    expect(wideAt, '叠加层按宽 / 竖屏分支').toBeGreaterThanOrEqual(0)
    const wideBranch = until(overlay, wideAt, '} else {')
    const portraitBranch = matching(overlay, overlay.indexOf('{', overlay.indexOf('} else {', wideAt)), '{', '}')
    // 实现评审返工 V1（方案 B，API 36 模拟器实测）：清单未声明 windowSoftInputMode，API 35+ 强制 edge-to-edge 下
    // 键盘弹起时系统已把整窗上移；内层 BotChatPage 自带的 imePadding 再在定高的贴底框里垫一次会把正文挤没，
    // 外层若再加 imePadding() 则与系统平移叠成第三次处理（标题 0×0、键盘上方大片留白）。
    // 外层只 consumeWindowInsets：子树里的 imePadding 修饰符不再垫（子树经修饰符读到的键盘 insets 为 0；getBottom 这类原始读法不受影响），
    // 对话框仍按屏高定高、随窗口停在键盘上方；键盘可见时只把对话框上移 12dp（offset）让同排发送 / 附件按钮的下缘离开键盘，
    // 系统整窗平移仍保留（fix-android-pixel-chat-ime-send-clearance）。offset 加在对话框上、不加在外层 Column 上：
    // 外层 Column 若垫 bottom padding 会缩小场景 Box 的高度，背后场景的像素块整数倍从 6 掉到 5（fix-android-pixel-chat-ime-move-only）。
    // 键盘高度在外层 Column 之前声明：getBottom 读的是原始 insets 值、不受 consume 影响；
    // 这里锁的是「先读、再在竖屏分支里用」的结构。
    const imeReadAt = portraitBranch.indexOf('val imeBottomPx = WindowInsets.ime.getBottom(LocalDensity.current)')
    const outerColumnAt = portraitBranch.indexOf('Column(')
    expect(imeReadAt, '竖屏分支先读键盘高度 imeBottomPx').toBeGreaterThanOrEqual(0)
    expect(outerColumnAt, '竖屏分支有外层 Column，且在读键盘高度之后').toBeGreaterThan(imeReadAt)
    const outerColumn = callArgs(portraitBranch, outerColumnAt, 'Column(')
    const consumeAt = outerColumn.indexOf('.consumeWindowInsets(WindowInsets.ime)')
    const lift = '.then(if (imeBottomPx > 0) Modifier.offset(y = -PIXEL_CHAT_IME_LIFT_DP) else Modifier)'
    const liftAt = portraitBranch.indexOf(lift)
    expect(consumeAt, '竖屏外层 Column 保留 consumeWindowInsets(WindowInsets.ime)').toBeGreaterThanOrEqual(0)
    expect(liftAt, '键盘可见时只把对话框上移 12dp（PIXEL_CHAT_IME_LIFT_DP 的 offset），键盘收起不加').toBeGreaterThanOrEqual(0)
    expect(outerColumn, '外层 Column 不得垫 padding 抬升（会缩小场景高度）').not.toContain('padding(bottom = PIXEL_CHAT_IME_LIFT_DP)')
    expect(outerColumn, 'offset 抬升加在对话框上、不加在外层 Column 上').not.toContain(lift)
    expect(count(portraitBranch, 'PIXEL_CHAT_IME_LIFT_DP'), '竖屏分支里抬升量只用统一常量 PIXEL_CHAT_IME_LIFT_DP，且恰一处').toBe(1)
    expect(portraitBranch, '贴底对话框仍按屏高定高（不被键盘挤压）')
      .toContain('.height(if (collapsed) ROOM_DIALOG_HANDLE_DP.dp else (screenHeightDp * ROOM_DIALOG_COMPACT_HEIGHT_FRACTION).dp)')
    expect(count(overlay, 'consumeWindowInsets(WindowInsets.ime)'), 'consumeWindowInsets(WindowInsets.ime) 只加在竖屏外层一处').toBe(1)
    expect(overlay, '叠加层不得自行按键盘垫 padding（会与系统平移叠成双重上移）').not.toContain('.imePadding()')
    expect(wideBranch, '宽屏分支不动（对话框是贴右浮层列）').not.toContain('consumeWindowInsets(')
  })

  it('private-chat-nav-closes-dialog：主动进入房间的入口都走统一 openPixelRoom，进房的同时关掉私聊叠加层', () => {
    const src = read(officeScreen)
    // 统一入口：先关私聊再切到房间；全文件只有这里把 navLevel 置为 Room（实现评审返工 N1）
    const defAt = src.indexOf('val openPixelRoom: (String, String) -> Unit =')
    expect(defAt, '必须抽出统一的 openPixelRoom').toBeGreaterThanOrEqual(0)
    const def = blockAfter(src, defAt, '= { floorId, roomId ->')
    const closeAt = def.indexOf('activePixelBotId = null')
    const navAt = def.indexOf('navLevel = PixelNavLevel.Room(floorId, roomId)')
    expect(closeAt, '进房先关私聊').toBeGreaterThanOrEqual(0)
    expect(navAt, '再切到房间').toBeGreaterThan(closeAt)
    const statements = def.slice(def.indexOf('->') + 2).split('\n').map((line) => line.trim())
      .filter((line) => line && line !== '}' && !line.startsWith('//'))
    expect(statements, '统一入口只做两件事：关私聊、切房间').toEqual(['activePixelBotId = null', 'navLevel = PixelNavLevel.Room(floorId, roomId)'])
    expect(count(src, 'navLevel = PixelNavLevel.Room('), '进入房间只经统一入口（全文件仅此一处赋值）').toBe(1)
    expect(count(src, 'openPixelRoom('), '五处进入房间的入口各调用一次').toBe(5)
    // ① 化身进楼（恢复 / 重校验 / 走门格）
    const avatarSync = blockAfter(src, src.indexOf('val syncNavWithAvatar: (String?) -> Unit ='), '= { roomId ->')
    expect(avatarSync, '化身进楼切到房间时关私聊').toContain('openPixelRoom(scene?.model?.roomById?.get(roomId)?.floorId ?: openFloorId, roomId)')
    expect(avatarSync, '回到室外仍是全景').toContain('navLevel = PixelNavLevel.Overview')
    // ② 收件箱 / 搜索的房间目标
    const inbox = blockAfter(src, src.indexOf('val openInboxTarget: (TeamInbox.Target) -> Unit ='), '= { target ->')
    expect(inbox, '收件箱 / 搜索进房走统一入口').toContain('openPixelRoom(roomEntry.sectionId ?: openFloorId, target.targetId)')
    expect(inbox, '进房仍清除该房间的对话框收起记录').toContain('setPixelRoomDialogCollapsed(target.targetId, false)')
    // ③ 农场看板进房
    const farm = until(src, src.indexOf('onOpenRoomBoard = { floorId, roomId ->'), 'pendingRoomBoard = roomId')
    expect(farm, '农场看板进房走统一入口').toContain('openPixelRoom(floorId, roomId)')
    // ④ 小镇建筑 ⑤ 搜索进房
    const town = until(src, src.indexOf('onOpenRoom = { floorId, roomId ->'), 'avatar = avatar,')
    expect(count(town, 'openPixelRoom(floorId, roomId)'), '小镇建筑与搜索进房两处都走统一入口').toBe(2)
    const fromSearch = until(src, src.indexOf('onOpenRoomFromSearch = { floorId, roomId ->'), 'onOpenBot = { botId ->')
    expect(fromSearch, '搜索进房仍清除该房间的对话框收起记录').toContain('setPixelRoomDialogCollapsed(roomId, false)')
  })
})

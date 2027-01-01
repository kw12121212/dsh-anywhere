// 安卓长消息「展开全文 ▾ / 收起 ▴」切换控件命中区结构断言（fix-android-collapse-hitarea）：
// CollapsibleMessageBody 的切换控件此前是文字宽度的 TextButton（Redmi 实测 clickable
// [69,1362][211,1494] 仅约 51dp 宽），而外层整个气泡 Surface 是 combinedClickable
// （[33,177][1003,1519]）：展开态点同一行右侧空白会落到外层气泡内容上（设计为无操作），
// 表现为「展开容易、收起总按到内容/失效」。修复要求切换控件是占满气泡内容整行宽、
// 最小 48dp 高的独立可点击 Row（Role.Button），保留既有双语 a11y 描述。
// 同时锁定 BotChatPage / RoomChatPage 的气泡点按切换契约（chat-tap-toggle-collapse）：
// 可折叠气泡点按双向切换（折叠态展开、展开态收起），长按行为不变。
// Android :app 没有 Compose 单测环境，本测试按项目既有 scripts/*.test.mts 做法锁定端侧结构契约。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const collapseSrcPath = join(
  repoRoot,
  'android/app/src/main/kotlin/work/keepwriting/dshanywhere/CollapsibleMessage.kt',
)
const chatPages = [
  join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere/BotChatPage.kt'),
  join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere/RoomChatPage.kt'),
]
const read = (path: string): string => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')

describe('长消息展开/收起切换控件整行命中区（fix-android-collapse-hitarea）', () => {
  it('CollapsibleMessageBody 的切换控件是整行宽、>=48dp、Role.Button 的独立可点 Row，保留 a11y 描述与 onToggle', () => {
    const src = read(collapseSrcPath)
    const a11yAt = src.indexOf('val a11yState')
    expect(a11yAt, 'missing val a11yState in CollapsibleMessage.kt').toBeGreaterThanOrEqual(0)
    // 定位 a11yState 之后的切换控件源码段（到组件函数末尾）。
    const toggle = src.slice(a11yAt)
    expect(
      toggle,
      '切换控件必须声明 Modifier.fillMaxWidth() 占满气泡内容整行宽作为命中区（修复前 TextButton 只有约 51dp 文字宽度）',
    ).toContain('.fillMaxWidth()')
    expect(
      toggle,
      '切换控件必须匹配 minHeight = 48.dp 的最小点击热区',
    ).toMatch(/minHeight\s*=\s*48\.dp/)
    expect(
      toggle,
      '切换控件必须带可点击角色 Role.Button（clickable(role = Role.Button, onClick = onToggle)）',
    ).toContain('Role.Button')
    expect(
      toggle,
      '切换控件必须保留 onToggle 作为点击回调',
    ).toContain('onToggle')
    expect(
      toggle,
      '切换控件必须保留 contentDescription = a11yLabel（中英双语读屏描述）',
    ).toContain('contentDescription = a11yLabel')
    expect(
      toggle,
      '切换控件必须保留 stateDescription = a11yState（已展开/已折叠读屏状态）',
    ).toContain('stateDescription = a11yState')
  })

  it('BotChatPage 与 RoomChatPage 的气泡点按在可折叠时双向切换（折叠态展开、展开态收起）', () => {
    for (const path of chatPages) {
      const src = read(path)
      const gate = 'val collapsibleToggleEnabled = onToggleCollapse != null && collapseEval.collapsible'
      expect(src, `${path} 必须声明可折叠切换条件 ${gate}`).toContain(gate)
      expect(src.split(gate).length - 1, `${path} 的 ${gate} 必须恰 1 次`).toBe(1)
      expect(
        src,
        `${path} 旧守卫 if (!expanded && onToggleCollapse != null && collapseEval.collapsible) 必须已移除（展开态点按也要能收起）`
      ).not.toContain('if (!expanded && onToggleCollapse != null && collapseEval.collapsible)')
      const start = src.indexOf(').combinedClickable(')
      const end = src.indexOf('onLongClick = { if (!LinkLongPress.recent()) onLongPress() }')
      expect(start, `${path} 缺 ).combinedClickable(`).toBeGreaterThanOrEqual(0)
      expect(end, `${path} 缺 onLongClick 行`).toBeGreaterThan(start)
      const clickable = src.slice(start, end)
      expect(
        clickable,
        `${path} 气泡 onClick 必须在可折叠时调用 onToggleCollapse?.invoke()`
      ).toContain('if (collapsibleToggleEnabled) onToggleCollapse?.invoke()')
      expect(
        clickable,
        `${path} 气泡 onClick 不得再要求 !expanded（展开态点按应能收起）`
      ).not.toContain('!expanded')
    }
  })

  it('长按行为不变，可折叠气泡带双语点击动作名，短消息或无切换回调不触发', () => {
    for (const path of chatPages) {
      const src = read(path)
      expect(src, `${path} 长按行为必须不变`).toContain(
        'onLongClick = { if (!LinkLongPress.recent()) onLongPress() }'
      )
      expect(src, `${path} 必须导入 Role`).toContain('import androidx.compose.ui.semantics.Role')
      expect(src, `${path} 可折叠气泡必须带 onClickLabel`).toContain(
        'onClickLabel = if (collapsibleToggleEnabled) {'
      )
      expect(src, `${path} 点击动作名必须双语：收起/展开全文`).toContain(
        'if (expanded) tr("收起", "Collapse") else tr("展开全文", "Expand full text")'
      )
      expect(src, `${path} 可折叠气泡必须带 Role.Button`).toContain(
        'role = if (collapsibleToggleEnabled) Role.Button else null,'
      )
      expect(src, `${path} 必须复用共享组件 CollapsibleMessageBody(`).toContain(
        'CollapsibleMessageBody(',
      )
      // 防止 onToggleCollapse 回调被接成只展开的 expand：两页必须走页面级双向 toggle（R1 N4）
      expect(src.split('collapseState.toggle(').length - 1, `${path} 的 collapseState.toggle( 必须恰 1 次`).toBe(1)
      expect(
        src,
        `${path} 旧守卫必须已移除（短消息/无回调由 collapsibleToggleEnabled 条件覆盖，不得触发切换）`
      ).not.toContain('if (!expanded && onToggleCollapse != null && collapseEval.collapsible)')
    }
  })
})

// 安卓长消息「展开全文 ▾ / 收起 ▴」切换控件命中区结构断言（fix-android-collapse-hitarea）：
// CollapsibleMessageBody 的切换控件此前是文字宽度的 TextButton（Redmi 实测 clickable
// [69,1362][211,1494] 仅约 51dp 宽），而外层整个气泡 Surface 是 combinedClickable
// （[33,177][1003,1519]）：展开态点同一行右侧空白会落到外层气泡内容上（设计为无操作），
// 表现为「展开容易、收起总按到内容/失效」。修复要求切换控件是占满气泡内容整行宽、
// 最小 48dp 高的独立可点击 Row（Role.Button），保留既有双语 a11y 描述。
// 同时锁定 BotChatPage / RoomChatPage 的展开态外层点击守卫不变：仅折叠态点正文能展开。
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

  it('BotChatPage 与 RoomChatPage 保持仅折叠态点正文可展开的守卫并复用 CollapsibleMessageBody', () => {
    for (const path of chatPages) {
      const src = read(path)
      expect(
        src,
        `${path} 必须保留折叠态外层气泡点击守卫 if (!expanded && onToggleCollapse != null && collapseEval.collapsible)`,
      ).toContain('if (!expanded && onToggleCollapse != null && collapseEval.collapsible)')
      expect(src, `${path} 必须复用共享组件 CollapsibleMessageBody(`).toContain(
        'CollapsibleMessageBody(',
      )
    }
  })
})

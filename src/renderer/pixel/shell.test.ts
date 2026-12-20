// 像素办公室只读骨架视图模型的失败回归族（electron-office-readonly-shell t1）。
// 夹具取 testdata/dsbot 真实脱敏形态的结构（bots/rooms/sections/agents 与 live.work 等），
// 以合成 id 做最小变体；断言的是纯函数输出，不渲染 DOM。
import { describe, expect, it } from 'vitest'
import {
  blockScrolls,
  buildNeedsYou,
  buildSearchIndex,
  deriveUnread,
  initialNav,
  jumpToBlock,
  integerScale,
  navBack,
  navOpen,
  pendingRoomIds,
  search,
  shortcutFor,
  statusShape,
  visibleRange
} from './shell'
// 文案表在加载时把双语名称注入纯视图模型（开放工位区名、状态名）
import './i18n'

// 最小团队：两个分组、三个群、若干 Bot；字段形态按 tech/pixel-endpoints 的 scene-read-fields。
function team(): Record<string, unknown> {
  return {
    revision: 7,
    bots: [
      { id: 'bot-alice', name: 'Alice', sectionId: 'sec-a', sessionId: 's-a' },
      { id: 'bot-bob', name: 'Bob', sectionId: null, sessionId: 's-b' },
      { id: 'bot-carol', name: 'Carol', sectionId: 'sec-b', sessionId: 's-c' }
    ],
    sections: [
      { id: 'sec-a', name: '研发', collapsed: false },
      { id: 'sec-b', name: '运营', collapsed: false }
    ],
    rooms: [
      { id: 'room-1', name: '平台组', members: ['bot-alice'], admin: 'bot-alice', mode: 'admin', sectionId: 'sec-a' },
      { id: 'room-2', name: '发布组', members: ['bot-alice', 'bot-carol'], admin: 'bot-alice', mode: 'everyone', sectionId: 'sec-a' },
      { id: 'room-3', name: '客服组', members: ['bot-carol'], admin: 'bot-carol', mode: 'admin', sectionId: 'sec-b' }
    ],
    agents: []
  }
}

describe('navigation > 两级导航状态机', () => {
  it('小镇全景 → 建筑内部前进，面包屑「小镇」返回小镇全景（整镇取景）；不设楼层视图层级', () => {
    const s0 = initialNav()
    expect(s0).toEqual({ level: 'overview', floorId: null, roomId: null, blockId: null, trail: [] })
    // 从全景直接进建筑时楼层（街区键）由调用方先给
    const withFloor = { ...s0, floorId: 'sec-a' }
    const s1 = navOpen(withFloor, 'room', 'room-2')
    expect(s1.level).toBe('room')
    expect(s1.roomId).toBe('room-2')
    expect(s1.floorId).toBe('sec-a')
    expect(s1.trail).toEqual([{ level: 'room', id: 'room-2' }])
    // 返回：回到小镇全景，取景复位为整镇
    expect(navBack(s1)).toEqual(initialNav())
    // 全景再返回不越界
    expect(navBack(initialNav())).toEqual(initialNav())
    // 在小镇全景里前进到 overview 也是整镇
    expect(navOpen(s1, 'overview', '')).toEqual(initialNav())
  })

  it('街区跳转只换取景、仍在小镇全景内：null 整镇、plaza 广场、其余为街区 id', () => {
    const inRoom = navOpen({ ...initialNav(), floorId: 'sec-a' }, 'room', 'room-1')
    expect(jumpToBlock(inRoom, 'sec-b')).toEqual({ ...initialNav(), blockId: 'sec-b' })
    expect(jumpToBlock(inRoom, 'plaza')).toEqual({ ...initialNav(), blockId: 'plaza' })
    expect(jumpToBlock(inRoom, null)).toEqual(initialNav())
    expect(jumpToBlock(initialNav(), 'sec-b').level).toBe('overview')
  })
})

describe('overview > 等待处理的房间集合（小镇全景的「!」与列表徽标共用）', () => {
  it('有等待处理项的房间才进集合；列表视图模型（town.ts 的 buildTownBlocks）据它标 pending', () => {
    const live = { work: { approvals: [{ id: 'ap-1', roomId: 'room-1' }] } }
    expect([...pendingRoomIds(team(), live)]).toEqual(['room-1'])
    expect(pendingRoomIds(team(), null).size).toBe(0)
    // 坏数据不报错：缺 live、approvals 不是数组
    expect(pendingRoomIds({}, { work: { approvals: 'x' } }).size).toBe(0)
  })
})

describe('overview > 单街区 13 栋时该行横向滚动且不分页', () => {
  it('12 栋时不标记，13 栋时标记（列表始终列出全部建筑，不分页）', () => {
    expect(blockScrolls(12)).toBe(false)
    expect(blockScrolls(13)).toBe(true)
    expect(blockScrolls(0)).toBe(false)
  })
})

describe('needsyou > 待处理总数与按类型分节', () => {
  it('点击项给出目标聊天 id（不含任何写调用）', () => {
    const state = {
      ...team(),
      secretRequests: { 'bot-bob': [{ id: 'sr-1', sessionId: 's-b', name: 'API_KEY' }] }
    }
    const live = {
      work: { approvals: [{ id: 'ap-1', roomId: 'room-1', sessionId: 's-a' }] },
      userQuestions: { 's-c': [{ id: 'q-1', question: '继续吗？' }] }
    }
    const ny = buildNeedsYou(state, live)
    expect(ny.total).toBe(3)
    const kinds = ny.sections.map((s) => s.kind).sort()
    expect(kinds).toEqual(['approval', 'question', 'secret'])
    const approval = ny.sections.find((s) => s.kind === 'approval')
    expect(approval?.items[0].chatId).toBe('room-1')
    expect(approval?.items[0].chatKind).toBe('room')
    const secret = ny.sections.find((s) => s.kind === 'secret')
    expect(secret?.items[0].chatId).toBe('bot-bob')
    expect(secret?.items[0].chatKind).toBe('bot')
    // 条目只有展示与跳转所需字段：没有动作、没有参数、没有端点
    // 【适配理由】pixel-town-bulletin-board：条目多一个只供公告栏头像位展示的 botId（解析不到时为 null），仍不含动作、参数与端点
    // 【适配理由】pixel-town-daily-news：条目再多一个只供小镇日报算最早等待时长的 at（epoch 毫秒，解析不到为 null），
    // 仍不含动作、参数与端点；原断言意图（条目只含展示、跳转与其派生所需的字段）不变
    for (const s of ny.sections) {
      for (const item of s.items) {
        expect(Object.keys(item).sort()).toEqual(['at', 'botId', 'chatId', 'chatKind', 'kind', 'summary', 'title'])
      }
    }
  })

  it('botId 只供公告栏头像位展示（pixel-town-bulletin-board）：审批取条目的 botId（没有则 null）、提问取会话解析出的 Bot id（解析不到为 null）、其余取 map 键；计数、分节与顺序不变', () => {
    const state = {
      ...team(),
      secretRequests: { 'bot-bob': [{ id: 'sr-1', sessionId: 's-b', name: 'API_KEY' }] },
      connectorRequests: { 'bot-alice': [{ id: 'cr-1', name: 'github' }] },
      learning: { 'bot-carol': ['材料'] },
      browserHolds: { 'bot-bob': { by: 'bot' }, 'bot-alice': { by: 'user' } }
    }
    const live = {
      work: {
        approvals: [
          { id: 'ap-1', roomId: 'room-1', botId: 'bot-alice', tool: 'bash' },
          { id: 'ap-2', roomId: 'room-3', tool: 'bash' }
        ]
      },
      userQuestions: { 's-c': [{ id: 'q-1', question: '继续吗？' }], 's-nobody': [{ id: 'q-2', question: '再来？' }] }
    }
    const ny = buildNeedsYou(state, live)
    const by = (kind: string): (string | null)[] | undefined => ny.sections.find((s) => s.kind === kind)?.items.map((i) => i.botId)
    expect(by('approval')).toEqual(['bot-alice', null])
    // 提问条目按会话逐条解析：解析得到 Bot 的取 Bot id，会话对不上任何 Bot 的为 null
    expect(by('question')?.slice().sort()).toEqual(['bot-carol', null])
    expect(by('secret')).toEqual(['bot-bob'])
    expect(by('connector')).toEqual(['bot-alice'])
    expect(by('learning')).toEqual(['bot-carol'])
    expect(by('browser')).toEqual(['bot-bob']) // by 为 user 的浏览器交接不进「需要你」
    expect(ny.total).toBe(8)
    expect(ny.sections.map((s) => s.kind)).toEqual(['question', 'approval', 'secret', 'connector', 'learning', 'browser'])
  })

  it('at 时间戳（pixel-town-daily-news）：审批取 at、提问取 askedAt 或 at、密钥与连接器请求取 askedAt，learning / browser 为 null；非有限或不大于 0 按 null；分节、计数与顺序不变', () => {
    const T0 = 1_700_000_000_000
    const state = {
      ...team(),
      secretRequests: {
        'bot-bob': [
          { id: 'sr-1', sessionId: 's-b', name: 'API_KEY', askedAt: T0 },
          { id: 'sr-2', sessionId: 's-b', name: 'OTHER' }
        ]
      },
      connectorRequests: { 'bot-alice': [{ id: 'cr-1', name: 'github', askedAt: T0 + 500 }] },
      learning: { 'bot-carol': ['材料'] },
      browserHolds: { 'bot-bob': { by: 'bot' } }
    }
    const live = {
      work: {
        approvals: [
          { id: 'ap-1', roomId: 'room-1', tool: 'bash', at: T0 + 100_000 },
          { id: 'ap-2', roomId: 'room-3', tool: 'bash', at: 0 },
          { id: 'ap-3', roomId: 'room-3', tool: 'bash', at: Number.NaN },
          { id: 'ap-4', roomId: 'room-3', tool: 'bash', at: -5 },
          { id: 'ap-5', roomId: 'room-3', tool: 'bash', at: String(T0) }
        ]
      },
      userQuestions: [
        {
          sessionId: 's-a',
          // 分组自带时间戳：组内没有时间戳的条目回落到它
          askedAt: T0 + 199_000,
          questions: [
            { id: 'q1', question: '数组形态带 askedAt', askedAt: T0 + 200_000 },
            { id: 'q2', question: '数组形态只带 at', at: T0 + 201_000 },
            { id: 'q3', question: 'askedAt 非法时回落到 at', askedAt: 0, at: T0 + 202_000 },
            { id: 'q4', question: '条目没有时间戳时用分组的' }
          ]
        },
        { sessionId: 's-b', question: '条目自带提问', askedAt: T0 + 203_000 }
      ],
      questions: {
        's-c': { id: 'q5', question: '映射形态', at: T0 + 204_000 },
        's-b': { questions: [{ id: 'q6', question: '映射形态的嵌套分组用分组时间戳' }], at: T0 + 205_000 }
      }
    }
    const ny = buildNeedsYou(state, live)
    const ats = (kind: string): (number | null)[] | undefined => ny.sections.find((s) => s.kind === kind)?.items.map((i) => i.at)
    expect(ats('approval')).toEqual([T0 + 100_000, null, null, null, null])
    expect(ats('question')).toEqual([T0 + 200_000, T0 + 201_000, T0 + 202_000, T0 + 199_000, T0 + 203_000, T0 + 204_000, T0 + 205_000])
    expect(ats('secret')).toEqual([T0, null])
    expect(ats('connector')).toEqual([T0 + 500])
    expect(ats('learning')).toEqual([null])
    expect(ats('browser')).toEqual([null])
    // 时间戳只新增字段：分节、计数与顺序和没有时间戳时完全一样
    expect(ny.total).toBe(17)
    expect(ny.sections.map((s) => s.kind)).toEqual(['question', 'approval', 'secret', 'connector', 'learning', 'browser'])
    expect(ny.sections.map((s) => s.items.length)).toEqual([7, 5, 2, 1, 1, 1])
  })

  it('同时解析 0.4.3+ 数组形态 userQuestions[] 与 state.questions（ask_user 映射），不互斥降级', () => {
    const state = {
      ...team(),
      userQuestions: [
        { sessionId: 's-a', questions: [{ id: 'q1', question: '来自数组形态的提问' }, {}] },
        { sessionId: '', questions: [{ id: 'q-empty', question: '空会话应跳过' }] }
      ],
      questions: {
        's-b': { id: 'q2', question: '来自 ask_user 映射的提问' },
        '': { id: 'q-empty-2', question: '空键应跳过' },
        's-c': {}
      }
    }
    const ny = buildNeedsYou(state, null)
    expect(ny.total).toBe(2)
    const qSection = ny.sections.find((s) => s.kind === 'question')
    expect(qSection?.items.map((i) => i.summary)).toEqual([
      '来自数组形态的提问',
      '来自 ask_user 映射的提问'
    ])
    expect(qSection?.items[0]).toMatchObject({ chatId: 'room-1', chatKind: 'room', title: 'Alice' })
    expect(qSection?.items[1]).toMatchObject({ chatId: 'bot-bob', chatKind: 'bot', title: 'Bob' })
    // 小镇全景的等待处理集合同样点亮 Alice 所在的房间（「!」与列表徽标共用这一份判定）
    expect([...pendingRoomIds(state, null)]).toEqual(['room-1'])
  })
})

describe('search > 按房间名与 Bot 名搜索', () => {
  it('大小写不敏感，确认后给出进入目标', () => {
    const index = buildSearchIndex(team())
    expect(index.length).toBe(6) // 3 房 + 3 Bot
    expect(search(index, 'alice').map((h) => h.id)).toEqual(['bot-alice'])
    expect(search(index, 'ALICE').map((h) => h.id)).toEqual(['bot-alice'])
    const hit = search(index, '平台')[0]
    expect(hit.kind).toBe('room')
    expect(hit.id).toBe('room-1')
    expect(hit.floorId).toBe('sec-a')
    // 无命中给空数组而不是抛错
    expect(search(index, '不存在的名字')).toEqual([])
  })
})

describe('unread > 未读由团队数据与已读集合派生', () => {
  it('按 harness 主机隔离、不同主机互不可见', () => {
    const state = {
      ...team(),
      unread: { 'room-1': 3, 'room-2': 0, 'bot-bob': 5 }
    }
    const viewA = deriveUnread(state, new Set(['room-1']))
    expect(viewA.counts['room-1']).toBe(0) // 已读清零
    expect(viewA.counts['bot-bob']).toBe(5)
    expect(viewA.total).toBe(5)
    // 另一主机的已读集合不同 → 派生结果不同（隔离由主进程按主机取集合，这里断言集合决定结果）
    const viewB = deriveUnread(state, new Set(['bot-bob']))
    expect(viewB.counts['bot-bob']).toBe(0)
    expect(viewB.counts['room-1']).toBe(3)
  })
})

describe('scale > 整数倍缩放选择', () => {
  it('任意视口下选不超过视口的最大整数倍，DPR 变化仍为整数', () => {
    // 内容 320x180，视口 1000x700 → 最大整数倍 3（960x540），4 倍是 1280 超宽
    expect(integerScale(320, 180, 1000, 700, 1)).toBe(3)
    // 视口比内容还小 → 至少 1（不取 0）
    expect(integerScale(320, 180, 100, 100, 1)).toBe(1)
    // DPR 2：视口物理像素翻倍，但倍数仍是整数
    const s = integerScale(320, 180, 1000, 700, 2)
    expect(Number.isInteger(s)).toBe(true)
    expect(s).toBe(6)
  })
})

describe('viewport > 楼层视图只计算可见区域的绘制范围', () => {
  it('滚动偏移非负整数，范围不超出内容', () => {
    const r = visibleRange(2000, 1200, 400, 300, 640, 480)
    expect(r).toEqual({ x: 400, y: 300, w: 640, h: 480 })
    // 负偏移钳到 0
    expect(visibleRange(2000, 1200, -50, -1, 640, 480)).toMatchObject({ x: 0, y: 0 })
    // 滚到末尾不越界
    const end = visibleRange(2000, 1200, 1900, 1150, 640, 480)
    expect(end.x + end.w).toBe(2000)
    expect(end.y + end.h).toBe(1200)
    // 小数偏移向下取整（像素对齐）
    expect(visibleRange(2000, 1200, 10.7, 20.2, 640, 480)).toMatchObject({ x: 10, y: 20 })
  })
})

describe('a11y > 状态形状加颜色双重区分、仅图标按钮带可读名称', () => {
  it('每种状态一个不同形状并带可读名称', () => {
    const statuses = ['error', 'offline', 'paused', 'waiting', 'working', 'done', 'idle']
    const shapes = statuses.map((s) => statusShape(s).shape)
    expect(new Set(shapes).size).toBe(statuses.length) // 形状互不相同
    for (const s of statuses) {
      expect(statusShape(s).name.length).toBeGreaterThan(0) // 有可读名称
    }
  })
})

describe('shortcut > 修饰键按平台判定', () => {
  it('macOS 用 Cmd、其余用 Ctrl，Ctrl/Cmd+K 与 Ctrl/Cmd+1 各对应搜索与需要你', () => {
    expect(shortcutFor('darwin', 'k')).toBe('cmd+k')
    expect(shortcutFor('darwin', '1')).toBe('cmd+1')
    expect(shortcutFor('linux', 'k')).toBe('ctrl+k')
    expect(shortcutFor('win32', '1')).toBe('ctrl+1')
  })
})

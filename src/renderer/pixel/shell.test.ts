// 像素办公室只读骨架视图模型的失败回归族（electron-office-readonly-shell t1）。
// 夹具取 testdata/dsbot 真实脱敏形态的结构（bots/rooms/sections/agents 与 live.work 等），
// 以合成 id 做最小变体；断言的是纯函数输出，不渲染 DOM。
import { describe, expect, it } from 'vitest'
import {
  buildNeedsYou,
  buildOverview,
  buildSearchIndex,
  deriveUnread,
  initialNav,
  integerScale,
  navBack,
  navOpen,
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

describe('navigation > 三级导航状态机', () => {
  it('总览→楼层→房间前进，面包屑逐级返回到原视图', () => {
    const s0 = initialNav()
    expect(s0.level).toBe('overview')
    const s1 = navOpen(s0, 'floor', 'sec-a')
    expect(s1.level).toBe('floor')
    expect(s1.floorId).toBe('sec-a')
    const s2 = navOpen(s1, 'room', 'room-2')
    expect(s2.level).toBe('room')
    expect(s2.roomId).toBe('room-2')
    expect(s2.floorId).toBe('sec-a')
    // 返回：房间→楼层（仍是 sec-a）→总览
    const b1 = navBack(s2)
    expect(b1.level).toBe('floor')
    expect(b1.floorId).toBe('sec-a')
    const b0 = navBack(b1)
    expect(b0.level).toBe('overview')
    // 总览再返回不越界
    expect(navBack(b0).level).toBe('overview')
  })
})

describe('overview > 房间格显示群名与成员数', () => {
  it('有等待处理项的房间才亮角标，总览不显示任务进度与状态点', () => {
    const live = { work: { approvals: [{ id: 'ap-1', roomId: 'room-1' }] } }
    const rows = buildOverview(team(), live)
    // 三个分组行：研发、运营，以及「开放工位区」——bot-bob 不属于任何分组，
    // 该层在模型里恒存在（需求方 2026-12-12 代定口径），显示与否交给视图层
    expect(rows.map((r) => r.name)).toEqual(['研发', '运营', '开放工位区'])
    const rd = rows[0]
    const cell = rd.rooms.find((r) => r.roomId === 'room-2')
    expect(cell?.name).toBe('发布组')
    expect(cell?.memberCount).toBe(2)
    // 只有 room-1 有审批 → 只有它亮角标
    expect(rd.rooms.find((r) => r.roomId === 'room-1')?.pending).toBe(true)
    expect(cell?.pending).toBe(false)
    // 房间格只有这四个字段：没有任务进度与状态点
    expect(Object.keys(cell ?? {}).sort()).toEqual(['memberCount', 'name', 'pending', 'roomId'])
  })
})

describe('overview > 单层 13 个房间时该层标记为横向滚动且不分页', () => {
  it('12 个时不标记，13 个时标记且房间数仍为 13（不分页）', () => {
    const mk = (n: number): Record<string, unknown> => ({
      bots: [{ id: 'bot-x', name: 'X', sectionId: 'sec', sessionId: 's' }],
      sections: [{ id: 'sec', name: '大层', collapsed: false }],
      rooms: Array.from({ length: n }, (_, i) => ({
        id: `room-${i}`,
        name: `群 ${i}`,
        members: ['bot-x'],
        admin: 'bot-x',
        mode: 'admin',
        sectionId: 'sec'
      })),
      agents: []
    })
    expect(buildOverview(mk(12), null)[0].scrolls).toBe(false)
    const big = buildOverview(mk(13), null)[0]
    expect(big.scrolls).toBe(true)
    expect(big.rooms).toHaveLength(13)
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
    for (const s of ny.sections) {
      for (const item of s.items) {
        expect(Object.keys(item).sort()).toEqual(['chatId', 'chatKind', 'kind', 'summary', 'title'])
      }
    }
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
    // buildOverview 也同步点亮 Alice 所在房间的 pending
    const overview = buildOverview(state, null)
    const room1 = overview.flatMap((f) => f.rooms).find((r) => r.roomId === 'room-1')
    expect(room1?.pending).toBe(true)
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

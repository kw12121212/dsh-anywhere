import { describe, expect, it } from 'vitest'
import {
  applyChatRefresh,
  applyRoomRefresh,
  computeNewMessageBadge,
  createOutboxEntry,
  decodeChatPage,
  decodeExchanges,
  decodeRunStats,
  formatFailureReason,
  formatRoundEvent,
  markOutboxAwaiting,
  markOutboxFailed,
  mergeEarlierPage,
  reconcileOutbox,
  resolveMember,
  ROUND_EVENTS,
  startOutboxRetry
} from './chat'

describe('聊天纯逻辑（electron-office-chat-core）', () => {
  it('私聊与群聊分页解码、向上加载去重合并与 room-chat tip 增量/fail-closed 退回整页', () => {
    const page1 = decodeChatPage({
      roomId: 'r1',
      items: [
        { id: 'm1', kind: 'user', text: 'hi', time: 100 },
        { id: 'm2', kind: 'bot', botId: 'b1', text: 'hello', time: 101 }
      ],
      tip: { boot: 'b', seq: 2 },
      running: true,
      speaking: 'b1'
    })
    expect(page1.items).toHaveLength(2)
    expect(page1.running).toBe(true)
    expect(page1.speaking).toBe('b1')

    // 增量追加
    const inc = decodeChatPage({
      roomId: 'r1',
      incremental: true,
      items: [
        { id: 'm2', kind: 'bot', botId: 'b1', text: 'hello', time: 101 },
        { id: 'm3', kind: 'bot', botId: 'b1', text: 'world', time: 102 }
      ]
    })
    const mergedInc = applyRoomRefresh(page1.items, inc)
    expect(mergedInc.map((i) => i.id)).toEqual(['m1', 'm2', 'm3'])

    // 非 incremental：fail-closed 退回整页
    const full = decodeChatPage({
      roomId: 'r1',
      items: [{ id: 'm9', kind: 'bot', text: 'fresh', time: 200 }]
    })
    expect(applyRoomRefresh(mergedInc, full).map((i) => i.id)).toEqual(['m9'])

    // 向上加载更早历史去重前置
    const earlier = decodeChatPage({
      items: [
        { id: 'm0', kind: 'user', text: 'old', time: 50 },
        { id: 'm1', kind: 'user', text: 'hi', time: 100 }
      ]
    }).items
    expect(mergeEarlierPage(page1.items, earlier).map((i) => i.id)).toEqual(['m0', 'm1', 'm2'])
  })

  it('chat-outbox 对账：早前相同文字不被误判，私聊按 seq、群聊按 time 确认并移除', () => {
    const oldChatItems = decodeChatPage({
      sessionId: 's1',
      items: [{ id: 's1:1', kind: 'user', text: 'hello', seq: 1, time: 100 }]
    }).items
    const entry = markOutboxAwaiting(createOutboxEntry('loc-1', 'req-1', 'hello', oldChatItems))
    // 仅有早前相同文字时不确认
    expect(reconcileOutbox([entry], oldChatItems, 'chat')).toHaveLength(1)
    // 服务端出现 seq=2 的新行后确认并移除
    const newerChatItems = [
      ...oldChatItems,
      ...decodeChatPage({ sessionId: 's1', items: [{ id: 's1:2', kind: 'user', text: 'hello', seq: 2, time: 105 }] }).items
    ]
    expect(reconcileOutbox([entry], newerChatItems, 'chat')).toHaveLength(0)

    // 群聊无 seq，按 time 确认
    const oldRoomItems = decodeChatPage({
      roomId: 'r1',
      items: [{ id: 'line:1', kind: 'user', text: 'ping', time: 200 }]
    }).items
    const roomEntry = markOutboxAwaiting(createOutboxEntry('loc-2', 'req-2', 'ping', oldRoomItems))
    expect(reconcileOutbox([roomEntry], oldRoomItems, 'room')).toHaveLength(1)
    const newerRoomItems = [
      ...oldRoomItems,
      ...decodeChatPage({ roomId: 'r1', items: [{ id: 'line:2', kind: 'user', text: 'ping', time: 205 }] }).items
    ]
    expect(reconcileOutbox([roomEntry], newerRoomItems, 'room')).toHaveLength(0)
  })

  it('发送失败手动重试复用同一 requestId，重试中不可再点', () => {
    const sending = createOutboxEntry('loc-1', 'req-orig', 'test', [])
    expect(startOutboxRetry(sending)).toBeNull()
    const failed = markOutboxFailed(sending, 'unavailable', 'req-server-echo')
    expect(failed.status).toBe('failed')
    expect(failed.requestId).toBe('req-server-echo')
    const retrying = startOutboxRetry(failed)
    expect(retrying?.status).toBe('sending')
    expect(retrying?.requestId).toBe('req-server-echo')
  })

  it('全部 9 种轮次事件系统行与 failed 四级回退（中英文）', () => {
    for (const ev of ROUND_EVENTS) {
      expect(formatRoundEvent({ event: ev, code: null, text: '' }, 'zh').length).toBeGreaterThan(0)
      expect(formatRoundEvent({ event: ev, code: null, text: '' }, 'en').length).toBeGreaterThan(0)
    }
    expect(formatFailureReason({ code: 'RATE_LIMITED', text: 'raw' }, 'zh')).toBe('请求频率受限')
    expect(formatFailureReason({ code: 'UNKNOWN_X', text: 'detail msg' }, 'zh')).toBe('detail msg')
    expect(formatFailureReason({ code: 'UNKNOWN_X', text: '' }, 'zh')).toBe('UNKNOWN_X')
    expect(formatFailureReason({ code: null, text: '' }, 'en')).toBe('Unknown error')
  })

  it('成员归属名册优先与降级、运行统计与 Bot 间消息解码、离底新消息计数', () => {
    const roster = new Map([['b1', { name: '架构师', color: 'blue' }]])
    const item = decodeChatPage({ items: [{ id: '1', kind: 'bot', botId: 'b1', name: 'old', text: 'x' }] }).items[0]!
    expect(resolveMember(roster, item, 'zh')).toEqual({ name: '架构师', color: 'blue' })
    const unknown = decodeChatPage({ items: [{ id: '2', kind: 'bot', text: 'x' }] }).items[0]!
    expect(resolveMember(roster, unknown, 'en').name).toBe('Some Bot')

    const stats = decodeRunStats({
      sessionStats: { turns: 3, steps: 9, llmMs: 1200, toolMs: 300 },
      tokenUsage: { uncachedInputTokens: 100, outputTokens: 50, cacheReadTokens: 400 },
      contextPressure: { pressureTokens: 500, contextWindow: 128000 }
    })
    expect(stats?.turns).toBe(3)
    expect(stats?.contextWindow).toBe(128000)
    expect(decodeRunStats(null)).toBeNull()

    const ex = decodeExchanges([{ id: 'e1', from: 'Chief', to: '程序员', text: 'go', length: 2, at: 1000 }])
    expect(ex).toHaveLength(1)
    expect(ex[0]?.to).toBe('程序员')

    expect(computeNewMessageBadge(2, 5, false, 1)).toBe(4)
    expect(computeNewMessageBadge(2, 5, true, 4)).toBe(0)
  })

  it('kind=answer 有可读文本时解码为 user 消息，无可读正文时返回 null 过滤而不渲染空行', () => {
    const page = decodeChatPage({
      sessionId: 's1',
      items: [
        { id: 'a1', kind: 'answer', answer: '确认执行', seq: 10, time: 1000 },
        { id: 'a2', kind: 'answer', text: '选择方案 B', seq: 11, time: 1001 },
        { id: 'a3', kind: 'answer', seq: 12, time: 1002 },
        { id: 'a4', kind: 'answer', text: '   ', seq: 13, time: 1003 },
        { id: 'a5', kind: 'answer', answers: [{ id: 'q1', selected: ['方案 A'], custom: '补充说明' }], seq: 14, time: 1004 },
        { id: 'a6', kind: 'answer', answers: [{ id: 'q2', selected: [] }], seq: 15, time: 1005 }
      ]
    })
    expect(page.items).toHaveLength(3)
    expect(page.items[0]).toMatchObject({ id: 'a1', kind: 'user', text: '确认执行' })
    expect(page.items[1]).toMatchObject({ id: 'a2', kind: 'user', text: '选择方案 B' })
    expect(page.items[2]).toMatchObject({ id: 'a5', kind: 'user', text: '方案 A / 补充说明' })
  })

  it('按消息id合并刷新不清空已有与进行中回复', () => {
    const prev = decodeChatPage({
      items: [
        { id: 'm1', kind: 'user', text: 'hi', time: 1 },
        { id: 'm2', kind: 'bot', botId: 'b1', text: 'streaming par', time: 2 },
        { id: 'm3', kind: 'bot', botId: 'b1', text: 'in-flight reply', time: 3 }
      ]
    }).items
    // 新页：m1 文本更新、m2 续接完整、追加 m4；m3 不在新页（服务端最新页尚未包含进行中的回复）
    const next = applyChatRefresh(
      prev,
      decodeChatPage({
        items: [
          { id: 'm1', kind: 'user', text: 'hi (edited)', time: 1 },
          { id: 'm2', kind: 'bot', botId: 'b1', text: 'streaming partial and complete', time: 2 },
          { id: 'm4', kind: 'bot', botId: 'b1', text: 'appended', time: 4 }
        ]
      }).items
    )
    expect(next.map((i) => i.id)).toEqual(['m1', 'm2', 'm3', 'm4'])
    expect(next[0]!.text).toBe('hi (edited)')
    expect(next[1]!.text).toBe('streaming partial and complete')
    expect(next[2]!.text).toBe('in-flight reply')
    // 已显示的 id 保持原位置；重复 id 只留一项（已显示内重复 / 新页内重复 / 两边都有）
    expect(applyChatRefresh([...prev, prev[0]!], [prev[1]!, prev[1]!]).map((i) => i.id)).toEqual(['m1', 'm2', 'm3'])
    expect(applyChatRefresh([], next)).toEqual(next)
    expect(applyChatRefresh(prev, [])).toEqual(prev)
  })
})

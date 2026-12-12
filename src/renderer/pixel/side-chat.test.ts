import { describe, expect, it } from 'vitest'
import {
  buildBtwDeletePayload,
  buildSideAskPayload,
  buildSideCancelPayload,
  buildSideClosePayload,
  buildSideNewPayload,
  decodeBtwCard,
  decodeSideChats
} from './side-chat'

describe('Side chat 与 btw 卡纯逻辑（electron-office-side-chat）', () => {
  it('解码 state.sideChats 并按 sessionId 过滤，识别作答中与已回答条目', () => {
    const chats = decodeSideChats(
      [
        {
          chatId: 'sc-1',
          sessionId: 'bot-a',
          entries: [
            { entryId: 'e1', question: 'why?', answer: 'because' },
            { entryId: 'e2', question: 'next?', answering: true }
          ]
        },
        { chatId: 'sc-2', sessionId: 'bot-b', entries: [] }
      ],
      'bot-a'
    )
    expect(chats).toHaveLength(1)
    expect(chats[0]?.entries[0]?.answering).toBe(false)
    expect(chats[0]?.entries[1]?.answering).toBe(true)
  })

  it('解码 btw 卡并锁定 0.4.7 精确请求体字段名（chatId/entryId/cardId）', () => {
    expect(decodeBtwCard({ cardId: 'c1', question: 'q', answer: 'a' })).toEqual({ cardId: 'c1', question: 'q', answer: 'a' })
    expect(decodeBtwCard({ id: '' })).toBeNull()
    expect(buildSideNewPayload('s1')).toEqual({ sessionId: 's1' })
    expect(buildSideAskPayload('s1', 'hi', null)).toEqual({ sessionId: 's1', text: 'hi', recent: true })
    expect(buildSideAskPayload('s1', 'hi', 'sc-1')).toEqual({ sessionId: 's1', text: 'hi', chatId: 'sc-1' })
    expect(buildSideCancelPayload('sc-1', 'e1')).toEqual({ chatId: 'sc-1', entryId: 'e1' })
    expect(buildSideClosePayload('sc-1')).toEqual({ chatId: 'sc-1' })
    expect(buildBtwDeletePayload('s1', 'c1')).toEqual({ sessionId: 's1', cardId: 'c1' })
  })
})

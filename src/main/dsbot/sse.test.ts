import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BACKOFF_MAX_MS, SseParser, backoffMs, isRotation, sendableEventId } from './sse'
import type { SseFrame } from './sse'

const stream = readFileSync(join(__dirname, '../../../testdata/dsbot/feed-stream-043.sse'), 'utf8')

function parseAll(chunks: string[]): { frames: SseFrame[]; parser: SseParser } {
  const parser = new SseParser()
  const frames = chunks.flatMap((chunk) => parser.feed(chunk))
  return { frames, parser }
}

describe('SseParser', () => {
  it('解析真实 0.4.3 feed 夹具：帧带 boot:seq id，识别 rotate 注释', () => {
    const { frames, parser } = parseAll([stream])
    expect(frames.length).toBeGreaterThan(0)
    expect(frames[0]).toMatchObject({ event: 'hello', id: '00000000-0000-4000-8000-000000000043:3387' })
    expect(JSON.parse(frames[0]?.data ?? '{}')).toMatchObject({ resumed: false, feedSeq: 3387 })
    expect(parser.rotated).toBe(true)
    expect(parser.lastEventId).toBe(frames.at(-1)?.id)
  })

  it('任意两处切分得到同样的帧（分块边界穷举）', () => {
    const sample = 'id: a:1\r\nevent: live\ndata: {"x":1}\n\n: keepalive\n\nid: a:2\nevent: revision\ndata: {"revision":2}\ndata: tail\n\n'
    const expected = parseAll([sample]).frames
    expect(expected).toEqual([
      { event: 'live', data: '{"x":1}', id: 'a:1' },
      { event: 'revision', data: '{"revision":2}\ntail', id: 'a:2' }
    ])
    for (let i = 0; i <= sample.length; i += 1) {
      for (let j = i; j <= sample.length; j += 7) {
        const { frames, parser } = parseAll([sample.slice(0, i), sample.slice(i, j), sample.slice(j)])
        expect(frames).toEqual(expected)
        expect(parser.lastEventId).toBe('a:2')
      }
    }
  })

  it('半帧不推进最近事件 id', () => {
    const parser = new SseParser()
    parser.feed('id: a:1\nevent: live\ndata: {}\n\n')
    parser.feed('id: a:2\nevent: live\ndata: {}\n')
    expect(parser.lastEventId).toBe('a:1')
  })

  it('无 data 的空行只是心跳；无 event 名的帧为 message；空 id 清空最近 id；含 NUL 的 id 忽略', () => {
    const parser = new SseParser()
    expect(parser.feed('event: x\n\n')).toEqual([])
    expect(parser.feed('data: 1\n\n')).toEqual([{ event: 'message', data: '1', id: null }])
    parser.feed('id: a:1\ndata: 2\n\n')
    expect(parser.lastEventId).toBe('a:1')
    parser.feed('id\ndata: 3\n\n')
    expect(parser.lastEventId).toBeNull()
    parser.feed('id: a:5\ndata: 4\n\n')
    parser.feed('id: bad\u0000id\ndata: 5\n\n')
    expect(parser.lastEventId).toBe('a:5')
    expect(parser.rotated).toBe(false)
  })

  it('无 id 行的旧版帧不改变最近 id', () => {
    const parser = new SseParser()
    parser.feed('id: a:1\ndata: 1\n\n')
    parser.feed('event: live\ndata: 2\n\n')
    expect(parser.lastEventId).toBe('a:1')
  })
})

describe('isRotation', () => {
  it('存活不少于 1 秒且收到 rotate，或有 id 且正常关流', () => {
    expect(isRotation(true, null, false, 1_000)).toBe(true)
    expect(isRotation(false, 'a:1', true, 6_000)).toBe(true)
  })
  it('存活不足、读异常无 rotate、或无 id 正常结束都是断线', () => {
    expect(isRotation(true, 'a:1', true, 999)).toBe(false)
    expect(isRotation(false, 'a:1', false, 6_000)).toBe(false)
    expect(isRotation(false, null, true, 6_000)).toBe(false)
  })
})

describe('backoffMs', () => {
  it('1s 起指数增长，上限 60s', () => {
    expect([0, 1, 2, 5, 6, 7, 40].map(backoffMs)).toEqual([1_000, 2_000, 4_000, 32_000, BACKOFF_MAX_MS, BACKOFF_MAX_MS, BACKOFF_MAX_MS])
    expect(backoffMs(-3)).toBe(1_000)
  })
})

describe('sendableEventId', () => {
  it('含控制字符的游标不发送', () => {
    expect(sendableEventId('a:1')).toBe('a:1')
    expect(sendableEventId('a\n1')).toBeNull()
    expect(sendableEventId(null)).toBeNull()
  })
})

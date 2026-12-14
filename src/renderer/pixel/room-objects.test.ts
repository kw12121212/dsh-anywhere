import { describe, expect, it } from 'vitest'
import { decodeRoomGoal, decodeRoomProgress, decodeRoomTasks, decodeRoomTodos } from './room-objects'

describe('房间对象纯逻辑（electron-office-room-objects）', () => {
  it('待办排序：未完成在前、再按 createdAt 升序，畸形条目跳过', () => {
    const todos = decodeRoomTodos([
      { id: 't1', text: 'done old', done: true, createdAt: 10 },
      { id: 't2', text: 'open later', done: false, createdAt: 30 },
      { id: 't3', text: 'open earlier', done: false, createdAt: 20 },
      { id: '', text: 'bad' }
    ])
    expect(todos.map((t) => t.id)).toEqual(['t3', 't2', 't1'])
  })

  it('白板任务看板：开放与历史划分、按 startedAt 升序、只取最近一条备注与受阻原因', () => {
    const board = decodeRoomTasks({
      t_2: { id: 't_2', botId: 'b1', goal: 'blocked task', status: 'blocked', startedAt: 200, blocked: { cause: 'stopped' }, notes: [{ text: 'old' }, { text: 'latest' }] },
      t_1: { id: 't_1', botId: 'b2', goal: 'active task', status: 'active', startedAt: 100, progress: '50%' },
      t_3: { id: 't_3', botId: 'b1', goal: 'done task', status: 'done', startedAt: 50 }
    })
    expect(board.open.map((t) => t.id)).toEqual(['t_1', 't_2'])
    expect(board.open[1]?.blockedCause).toBe('stopped')
    expect(board.open[1]?.latestNote).toBe('latest')
    expect(board.history.map((t) => t.id)).toEqual(['t_3'])
  })

  it('群目标、阶段与群进度解码', () => {
    const goal = decodeRoomGoal({ title: 'Ship v2', status: 'active', stages: [{ title: 'S1', status: 'passed' }] })
    expect(goal?.title).toBe('Ship v2')
    expect(goal?.stages).toHaveLength(1)
    expect(decodeRoomGoal(null)).toBeNull()

    const progress = decodeRoomProgress([{ callId: 'c1', speaking: ['b1'], replies: [{}, {}] }])
    expect(progress).toEqual([{ callId: 'c1', speaking: ['b1'], replyCount: 2 }])
  })
})

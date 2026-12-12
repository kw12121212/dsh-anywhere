// 重绘调度的纯逻辑测试（electron-office-readonly-shell t4）：合并请求、隐藏暂停、恢复补画。
import { describe, expect, it } from 'vitest'
import { createScheduler, type SchedulerEnv } from './scheduler'

function fakeEnv(visible = true): SchedulerEnv & { frames: (() => void)[]; cancelled: unknown[] } {
  const frames: (() => void)[] = []
  const cancelled: unknown[] = []
  return {
    frames,
    cancelled,
    requestFrame: (cb) => {
      frames.push(cb)
      return frames.length
    },
    cancelFrame: (handle) => {
      cancelled.push(handle)
    },
    isVisible: () => visible
  }
}

describe('scheduler > 事件驱动重绘', () => {
  it('同一帧内的多次请求合并为一帧', () => {
    const env = fakeEnv()
    let painted = 0
    const s = createScheduler(env, () => {
      painted++
    })
    s.request()
    s.request()
    s.request()
    expect(env.frames.length).toBe(1)
    expect(s.pending()).toBe(true)
    env.frames[0]()
    expect(painted).toBe(1)
    expect(s.pending()).toBe(false)
  })

  it('页面不可见时不排队；恢复可见后补画一帧', () => {
    let visible = false
    const env = fakeEnv()
    env.isVisible = () => visible
    let painted = 0
    const s = createScheduler(env, () => {
      painted++
    })
    s.request()
    expect(env.frames.length).toBe(0) // 隐藏时不重绘
    visible = true
    s.resume()
    expect(env.frames.length).toBe(1) // 恢复补画
    env.frames[0]()
    expect(painted).toBe(1)
  })

  it('pause 作废排队中的帧，dispose 后不再响应', () => {
    const env = fakeEnv()
    let painted = 0
    const s = createScheduler(env, () => {
      painted++
    })
    s.request()
    s.pause()
    expect(s.pending()).toBe(false)
    expect(env.cancelled.length).toBe(1) // 排队帧被取消
    s.request()
    expect(env.frames.length).toBe(1) // 暂停期间不排新帧
    s.resume()
    env.frames[1]()
    expect(painted).toBe(1)
    s.dispose()
    s.request()
    expect(env.frames.length).toBe(2) // dispose 后不再排帧
  })

  it('排队帧执行时若已变为不可见则跳过绘制', () => {
    let visible = true
    const env = fakeEnv()
    env.isVisible = () => visible
    let painted = 0
    const s = createScheduler(env, () => {
      painted++
    })
    s.request()
    visible = false
    env.frames[0]()
    expect(painted).toBe(0)
  })
})

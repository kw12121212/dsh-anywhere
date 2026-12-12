// 重绘调度（纯逻辑，可注入）：只在数据变更或动画钩子请求时排队一帧；
// document.visibilityState 为 hidden 时暂停，恢复可见时补画一帧。
// 请求帧与可见性都经注入接口取得，便于单测且不依赖真实 DOM 时序。

export interface SchedulerEnv {
  /** 请求下一帧；返回可取消的句柄。 */
  requestFrame(callback: () => void): unknown
  cancelFrame(handle: unknown): void
  isVisible(): boolean
}

export interface RepaintScheduler {
  /** 请求重绘：合并同一帧内的多次请求。 */
  request(): void
  /** 窗口隐藏或最小化时调用：暂停并作废排队中的帧。 */
  pause(): void
  /** 恢复可见：补画一帧。 */
  resume(): void
  /** 当前是否有排队中的帧（测试可观测）。 */
  pending(): boolean
  dispose(): void
}

export function createScheduler(env: SchedulerEnv, paint: () => void): RepaintScheduler {
  let handle: unknown = null
  let paused = false
  const clear = (): void => {
    if (handle !== null) {
      env.cancelFrame(handle)
      handle = null
    }
  }
  return {
    request() {
      if (paused || !env.isVisible()) {
        return // 隐藏时不重绘（窗口隐藏或最小化时暂停）
      }
      if (handle !== null) return // 本帧已排队：合并
      handle = env.requestFrame(() => {
        handle = null
        if (paused || !env.isVisible()) return
        paint()
      })
    },
    pause() {
      paused = true
      clear()
    },
    resume() {
      paused = false
      this.request() // 恢复时补画一帧
    },
    pending() {
      return handle !== null
    },
    dispose() {
      paused = true
      clear()
    }
  }
}

/** 浏览器默认环境：requestAnimationFrame 与 document.visibilityState。 */
export function browserEnv(): SchedulerEnv {
  return {
    requestFrame: (callback) => window.requestAnimationFrame(callback),
    cancelFrame: (handle) => window.cancelAnimationFrame(handle as number),
    isVisible: () => document.visibilityState !== 'hidden'
  }
}

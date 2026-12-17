// 昼夜与四季的 e2e 时钟（electron-office-daylight，design 决策 e2e-daylight-determinism）：
// 画面按本机时钟的小时与月份取档，读 town-canvas 像素的用例必须与真实时间解耦。Electron 页面在 firstWindow 时已加载，
// 所以在拿到页面后用 addInitScript 注入假时钟并 reload，让首帧与之后的 reload 都按设定的时刻画。
// 假时钟按真实流逝前进（设定时刻 + performance.now 差值），不冻死，聊天节流等依赖时间流逝的逻辑照常工作；
// 不用 page.clock.install（会劫持 150ms 动画时钟的定时器）。
import type { Page } from '@playwright/test'

/** 既有读 town-canvas 像素的 e2e 统一冻结到的本地时刻：春季白天（4 月属春，12 点属白天）。 */
export const PIXEL_FROZEN_CLOCK = '2026-04-15T12:00:00'

/** 本地时间字符串（如 2026-04-15T12:00:00，不带时区）→ epoch 毫秒。测试进程与被测应用同机同时区，按本地时间折算。 */
export function localEpochMs(iso: string): number {
  const ms = new Date(iso).getTime()
  if (!Number.isFinite(ms)) throw new Error(`无法解析本地时间：${iso}`)
  return ms
}

/** 页面里由本 helper 暴露的拨钟入口：把假时钟拨到某个 epoch 毫秒（之后继续按真实流逝前进）。 */
interface PixelClockWindow {
  __setPixelClock(epochMs: number): void
}

/**
 * 给像素办公室页面安装假时钟并 reload：之后 Date.now() 与无参 new Date() 都返回「设定时刻 + 真实流逝」。
 * reload 后时钟回到初始设定时刻，需要别的时刻时再调 setPixelClock。
 */
export async function installPixelDaylightClock(page: Page, iso: string = PIXEL_FROZEN_CLOCK): Promise<void> {
  const epochMs = localEpochMs(iso)
  await page.addInitScript((baseMs: number) => {
    const RealDate = Date
    let base = baseMs
    let baseMono = performance.now()
    const now = (): number => base + (performance.now() - baseMono)
    // 用 Proxy 包住原生 Date：无参构造与 Date.now() 走假时钟，其余（带参构造、Date.parse、Date.UTC、instanceof）原样透传
    const PixelDate = new Proxy(RealDate, {
      construct(target, args: unknown[]) {
        return Reflect.construct(target, args.length === 0 ? [now()] : args)
      },
      apply() {
        return new RealDate(now()).toString()
      },
      get(target, prop, receiver) {
        if (prop === 'now') return () => now()
        return Reflect.get(target, prop, receiver)
      }
    })
    ;(window as unknown as { __setPixelClock: (ms: number) => void }).__setPixelClock = (ms: number): void => {
      base = ms
      baseMono = performance.now()
    }
    window.Date = PixelDate
  }, epochMs)
  await page.reload()
  await page.waitForFunction(() => typeof (window as unknown as { __setPixelClock?: unknown }).__setPixelClock === 'function')
}

/** 把页面里的假时钟拨到某个本地时间（不 reload）。 */
export async function setPixelClock(page: Page, iso: string): Promise<void> {
  const ms = localEpochMs(iso)
  await page.evaluate((epochMs: number) => {
    ;(window as unknown as PixelClockWindow).__setPixelClock(epochMs)
  }, ms)
}

/** 页面假时钟的当前毫秒数（用于断言时钟确实拨过去了）。 */
export function pixelClockNow(page: Page): Promise<number> {
  return page.evaluate(() => Date.now())
}

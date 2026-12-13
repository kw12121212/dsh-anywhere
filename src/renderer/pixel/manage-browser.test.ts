import { describe, expect, it } from 'vitest'
import {
  BROWSER_POLL_INTERVAL_MS,
  BrowserPollController,
  classifyBrowserFrameResult,
  deriveBrowserHoldState,
  formatBrowserLogSummary,
  resolveBrowserControls,
  type BrowserFrame
} from './manage-browser'

const SAMPLE_FRAME: BrowserFrame = {
  mime: 'image/jpeg',
  data: 'BASE64_SECRET_IMAGE_DATA',
  url: 'https://private.internal/secret?token=xyz',
  title: '机密页面标题'
}

describe('manage-browser', () => {
  it('轮询间隔为 2000ms，正确派生持有状态与宿主控制按钮', () => {
    expect(BROWSER_POLL_INTERVAL_MS).toBe(2000)
    expect(deriveBrowserHoldState(null)).toBe('bot-using')
    expect(deriveBrowserHoldState({ by: 'bot', reason: 'login' })).toBe('handoff')
    expect(deriveBrowserHoldState({ by: 'user', reason: 'stopped' })).toBe('stopped')
    expect(deriveBrowserHoldState({ by: 'user' })).toBe('user-taken')

    expect(resolveBrowserControls(false, 'bot-using', false)).toEqual({
      canTakeover: false,
      canGiveBack: false,
      canStop: true
    })
    expect(resolveBrowserControls(true, 'handoff', false)).toEqual({
      canTakeover: true,
      canGiveBack: true,
      canStop: true
    })
    expect(resolveBrowserControls(true, 'user-taken', true)).toEqual({
      canTakeover: false,
      canGiveBack: false,
      canStop: false
    })
  })

  it('分类 browser-frame 应答错误码', () => {
    expect(classifyBrowserFrameResult({ ok: true, value: SAMPLE_FRAME })).toEqual({
      kind: 'ok',
      frame: SAMPLE_FRAME
    })
    expect(classifyBrowserFrameResult({ ok: false, code: 'bot/browser-off' })).toEqual({
      kind: 'browser-off'
    })
    expect(classifyBrowserFrameResult({ ok: false, code: 'bot/not-found' })).toEqual({
      kind: 'not-open'
    })
    expect(
      classifyBrowserFrameResult({ ok: false, code: 'bot/internal', message: 'boom' })
    ).toEqual({ kind: 'error', code: 'bot/internal', message: 'boom' })
  })

  it('轮询控制器满足单飞、不可见停止、离线停止、代际过期丢弃与 browser-off 停止', () => {
    const ctrl = new BrowserPollController()
    expect(ctrl.canPoll()).toBe(false)

    ctrl.setTarget('b1')
    ctrl.setTarget('b1')
    ctrl.setVisibility(true)
    ctrl.setOnline(true)
    expect(ctrl.canPoll()).toBe(true)

    const t1 = ctrl.beginPoll()
    expect(t1).not.toBeNull()
    expect(ctrl.beginPoll()).toBeNull() // 单飞阻止并发

    // 切目标导致 t1 过期
    ctrl.setTarget('b2')
    expect(ctrl.finishPoll(t1!.gen, { kind: 'ok', frame: SAMPLE_FRAME })).toBe(false)
    expect(ctrl.getFrame()).toBeNull()

    // 正常完成一轮
    const t2 = ctrl.beginPoll()!
    expect(ctrl.finishPoll(t2.gen, { kind: 'ok', frame: SAMPLE_FRAME })).toBe(true)
    expect(ctrl.getFrame()).toEqual(SAMPLE_FRAME)

    // 不可见停止且丢弃在途
    const t3 = ctrl.beginPoll()!
    ctrl.setVisibility(false)
    expect(ctrl.canPoll()).toBe(false)
    expect(ctrl.finishPoll(t3.gen, { kind: 'ok', frame: SAMPLE_FRAME })).toBe(false)

    // 离线停止
    ctrl.setVisibility(true)
    ctrl.setOnline(false)
    expect(ctrl.canPoll()).toBe(false)

    // 收到 browser-off 后停止轮询
    ctrl.setOnline(true)
    const t4 = ctrl.beginPoll()!
    expect(ctrl.finishPoll(t4.gen, { kind: 'browser-off' })).toBe(true)
    expect(ctrl.isStoppedByHostOff()).toBe(true)
    expect(ctrl.canPoll()).toBe(false)
  })

  it('日志摘要绝不包含快照数据、页面标题或 URL', () => {
    const line = formatBrowserLogSummary('frame', 'ok')
    expect(line).toBe('browser:frame status=ok')
    expect(line).not.toContain(SAMPLE_FRAME.data)
    expect(line).not.toContain(SAMPLE_FRAME.url)
    expect(line).not.toContain(SAMPLE_FRAME.title)
  })
})

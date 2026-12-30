import { describe, expect, it } from 'vitest'
import {
  PIXEL_CHANNELS,
  PIXEL_OFFLINE_SIM_ARG,
  PIXEL_UPDATE_HTTP_TEST_ARG,
  pixelOfflineSimEnabled,
  pixelUpdateHttpTestEnabled
} from './pixel-channels'

describe('pixelOfflineSimEnabled（测试专用离线模拟门控）', () => {
  it('打包产物即使带测试参数也恒为关闭', () => {
    expect(pixelOfflineSimEnabled(true, ['/opt/dsh-anywhere/dsh-anywhere', PIXEL_OFFLINE_SIM_ARG])).toBe(false)
    expect(pixelOfflineSimEnabled(true, [])).toBe(false)
  })

  it('未打包无参数关闭，未打包带精确参数才开启', () => {
    expect(pixelOfflineSimEnabled(false, ['electron', '.'])).toBe(false)
    expect(pixelOfflineSimEnabled(false, ['electron', '.', '--other-flag'])).toBe(false)
    expect(pixelOfflineSimEnabled(false, ['electron', '.', `${PIXEL_OFFLINE_SIM_ARG}=1`])).toBe(false)
    expect(pixelOfflineSimEnabled(false, ['electron', '.', PIXEL_OFFLINE_SIM_ARG])).toBe(true)
  })
})

describe('pixelUpdateHttpTestEnabled（测试专用本地回环 HTTP 更新源门控）', () => {
  it('打包产物即使带测试参数也恒为关闭', () => {
    expect(pixelUpdateHttpTestEnabled(true, ['/opt/dsh-anywhere/dsh-anywhere', PIXEL_UPDATE_HTTP_TEST_ARG])).toBe(false)
    expect(pixelUpdateHttpTestEnabled(true, [])).toBe(false)
  })

  it('未打包无参数关闭，未打包带精确参数才开启', () => {
    expect(pixelUpdateHttpTestEnabled(false, ['electron', '.'])).toBe(false)
    expect(pixelUpdateHttpTestEnabled(false, ['electron', '.', '--other-flag'])).toBe(false)
    expect(pixelUpdateHttpTestEnabled(false, ['electron', '.', `${PIXEL_UPDATE_HTTP_TEST_ARG}=1`])).toBe(false)
    expect(pixelUpdateHttpTestEnabled(false, ['electron', '.', PIXEL_UPDATE_HTTP_TEST_ARG])).toBe(true)
  })
})

describe('PIXEL_CHANNELS 的玩家化身通道（pixel-office-player-avatar）', () => {
  it('登记 avatarGet 与 avatarSave 两条独立通道 id，与既有通道互不重复', () => {
    expect(PIXEL_CHANNELS.avatarGet).toBe('pixel:avatar-get')
    expect(PIXEL_CHANNELS.avatarSave).toBe('pixel:avatar-save')
    const ids = Object.values(PIXEL_CHANNELS)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('PIXEL_CHANNELS 的连接路线通道（home-route-manual-selection）', () => {
  it('登记三条独立通道 id，与既有通道互不重复', () => {
    expect([PIXEL_CHANNELS.homeRouteGet, PIXEL_CHANNELS.homeRouteSet, PIXEL_CHANNELS.homeRetry]).toEqual([
      'pixel:home-route-get',
      'pixel:home-route-set',
      'pixel:home-retry'
    ])
    const ids = Object.values(PIXEL_CHANNELS)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('PIXEL_CHANNELS 的已收获标记通道（pixel-town-harvest）', () => {
  it('登记 harvestGet 与 harvestMark 两条独立通道 id，与既有通道互不重复', () => {
    expect(PIXEL_CHANNELS.harvestGet).toBe('pixel:harvest-get')
    expect(PIXEL_CHANNELS.harvestMark).toBe('pixel:harvest-mark')
    const ids = Object.values(PIXEL_CHANNELS)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

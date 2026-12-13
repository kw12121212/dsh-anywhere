import { describe, expect, it } from 'vitest'
import { PIXEL_OFFLINE_SIM_ARG, pixelOfflineSimEnabled } from './pixel-channels'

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

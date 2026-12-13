import { describe, expect, it } from 'vitest'
import { PIXEL_ENTRY_ARG, PIXEL_OFFLINE_SIM_ARG, pixelEntryEnabled, pixelEntryURL, pixelOfflineSimEnabled } from './pixel-entry'

describe('pixelEntryEnabled（pixel-dev-entry-gated）', () => {
  it('打包产物不论是否带参数恒为关闭', () => {
    expect(pixelEntryEnabled(true, ['/opt/dsh-anywhere/dsh-anywhere', PIXEL_ENTRY_ARG])).toBe(false)
    expect(pixelEntryEnabled(true, [])).toBe(false)
  })

  it('未打包且带参数才开启', () => {
    expect(pixelEntryEnabled(false, ['electron', '.', PIXEL_ENTRY_ARG])).toBe(true)
    expect(pixelEntryEnabled(false, ['electron', '.'])).toBe(false)
    expect(pixelEntryEnabled(false, ['electron', '.', `${PIXEL_ENTRY_ARG}=1`])).toBe(false)
  })
})

describe('pixelOfflineSimEnabled（测试专用离线模拟门控）', () => {
  it('打包产物即使带测试参数也恒为关闭', () => {
    expect(pixelOfflineSimEnabled(true, ['/opt/dsh-anywhere/dsh-anywhere', PIXEL_OFFLINE_SIM_ARG])).toBe(false)
    expect(pixelOfflineSimEnabled(true, [])).toBe(false)
  })

  it('未打包无参数关闭，未打包带精确参数才开启', () => {
    expect(pixelOfflineSimEnabled(false, ['electron', '.'])).toBe(false)
    expect(pixelOfflineSimEnabled(false, ['electron', '.', PIXEL_ENTRY_ARG])).toBe(false)
    expect(pixelOfflineSimEnabled(false, ['electron', '.', `${PIXEL_OFFLINE_SIM_ARG}=1`])).toBe(false)
    expect(pixelOfflineSimEnabled(false, ['electron', '.', PIXEL_OFFLINE_SIM_ARG])).toBe(true)
  })
})

describe('pixelEntryURL', () => {
  it('开发服务器存在时加载其 pixel.html', () => {
    expect(pixelEntryURL(false, 'http://localhost:5173/')).toBe('http://localhost:5173/pixel.html')
    expect(pixelEntryURL(false, 'http://localhost:5173')).toBe('http://localhost:5173/pixel.html')
  })

  it('其余情况加载 app:// 构建产物', () => {
    expect(pixelEntryURL(false, undefined)).toBe('app://local/pixel.html')
    expect(pixelEntryURL(true, 'http://localhost:5173')).toBe('app://local/pixel.html')
  })
})

/**
 * 像素位图直写的纯逻辑核心（pixel-office-floor-display 与 pixel-office-palette-fixed）：
 * 调色板索引的原始位图 → RGBA 缓冲，整数倍放大、关闭插值（整数倍直写天然无插值）、
 * 视口裁剪。不依赖 DOM、Canvas 与 Electron API：调用方把缓冲 putImageData 到 Canvas。
 *
 * 场景色值只取 scene-core 的 paletteFor（tokens.pixel），本模块不硬编码任何颜色。
 */

export interface Rgba {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a: number
}

/** RGBA 缓冲：宽高乘 4 的字节数组，行主序。 */
export interface PixelBuffer {
  readonly width: number
  readonly height: number
  readonly data: Uint8ClampedArray
}

export function createBuffer(width: number, height: number, fill: Rgba): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fill.r
    data[i + 1] = fill.g
    data[i + 2] = fill.b
    data[i + 3] = fill.a
  }
  return { width, height, data }
}

/** 透明索引：图集里 alpha 为 0 的调色板项视为不画（保留缓冲底色）。 */
export function isTransparent(color: Rgba): boolean {
  return color.a === 0
}

export interface BlitOptions {
  /** 源位图（调色板索引，行主序）。 */
  source: Uint8Array
  sourceWidth: number
  sourceHeight: number
  /** 源位图里要画的起始格（帧内的起点）。 */
  sourceX: number
  sourceY: number
  /** 要画的宽高（格）。 */
  width: number
  height: number
  /** 目标缓冲里的落点（已按倍数放大后的物理像素坐标）。 */
  destX: number
  destY: number
  /** 整数倍放大：每个源格画 scale × scale 个物理像素。 */
  scale: number
  /** 调色板：索引 → RGBA。 */
  palette: readonly Rgba[]
}

/**
 * 把源位图的一个矩形区域按整数倍直写进缓冲（nearest-neighbor：每个源格铺满 scale × scale 块）。
 * 越界部分静默丢弃（视口裁剪由此成立，调用方不必预先裁剪源区域）。
 */
export function blitRect(buffer: PixelBuffer, options: BlitOptions): void {
  const { source, sourceWidth, sourceHeight, sourceX, sourceY, width, height, destX, destY, scale, palette } = options
  if (scale < 1 || !Number.isInteger(scale)) {
    throw new Error(`scale must be a positive integer, got ${scale}`)
  }
  for (let row = 0; row < height; row++) {
    const srcRow = sourceY + row
    if (srcRow < 0 || srcRow >= sourceHeight) continue
    for (let col = 0; col < width; col++) {
      const srcCol = sourceX + col
      if (srcCol < 0 || srcCol >= sourceWidth) continue
      const index = source[srcRow * sourceWidth + srcCol]
      const color = palette[index]
      if (color === undefined || isTransparent(color)) continue
      // 该源格铺 scale × scale 物理像素块
      const baseX = destX + col * scale
      const baseY = destY + row * scale
      for (let dy = 0; dy < scale; dy++) {
        const py = baseY + dy
        if (py < 0 || py >= buffer.height) continue
        for (let dx = 0; dx < scale; dx++) {
          const px = baseX + dx
          if (px < 0 || px >= buffer.width) continue
          const offset = (py * buffer.width + px) * 4
          buffer.data[offset] = color.r
          buffer.data[offset + 1] = color.g
          buffer.data[offset + 2] = color.b
          buffer.data[offset + 3] = color.a
        }
      }
    }
  }
}

/** 把缓冲写进 ImageData（唯一与 DOM 相关的形状：只认 ImageData 的 data 字段，由调用方传入）。 */
export function putBuffer(imageData: { data: Uint8ClampedArray }, buffer: PixelBuffer): void {
  if (imageData.data.length !== buffer.data.length) {
    throw new Error(`buffer/ImageData size mismatch: ${buffer.data.length} vs ${imageData.data.length}`)
  }
  imageData.data.set(buffer.data)
}

/**
 * 选择楼层视图的视口：以整数倍放大后能放进可用区域为准（整数倍放大不模糊），
 * 倍数至少为 1；内容不足一格时也按 1 倍。
 */
export function chooseScale(contentW: number, contentH: number, viewW: number, viewH: number): number {
  const fit = Math.min(Math.floor(viewW / contentW), Math.floor(viewH / contentH))
  return Math.max(1, Number.isFinite(fit) ? fit : 1)
}

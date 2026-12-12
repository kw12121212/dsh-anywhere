// Canvas 适配层：把纯逻辑产出的 PixelBuffer 写进 Canvas。这是像素页里唯一接触 Canvas 2D 的模块；
// 关闭插值与整数倍放大由调用方传入的 scale（integerScale 产出）保证，平滑开关恒为关闭。

import { putBuffer, type PixelBuffer } from './blit'

export interface PaintSurface {
  ctx: CanvasRenderingContext2D
  canvas: HTMLCanvasElement
}

/** 建立与视口同尺寸的绘制面：物理像素按设备像素比取整，CSS 尺寸同步。 */
export function createSurface(canvas: HTMLCanvasElement, cssW: number, cssH: number, dpr: number): PaintSurface {
  const w = Math.max(1, Math.floor(cssW * dpr))
  const h = Math.max(1, Math.floor(cssH * dpr))
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  canvas.style.width = `${cssW}px`
  canvas.style.height = `${cssH}px`
  const ctx = canvas.getContext('2d', { alpha: false })
  if (ctx === null) {
    throw new Error('Canvas 2D unavailable')
  }
  // 像素位图直写：关闭平滑，整数倍放大不模糊
  ctx.imageSmoothingEnabled = false
  return { ctx, canvas }
}

/** 把缓冲整幅画上去：ImageData 与缓冲同尺寸，逐字节拷贝后一次 put。 */
export function paint(surface: PaintSurface, buffer: PixelBuffer): void {
  const image = surface.ctx.createImageData(buffer.width, buffer.height)
  putBuffer(image, buffer)
  surface.ctx.putImageData(image, 0, 0)
}

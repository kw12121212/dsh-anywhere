// 像素字体字号换算（electron-office-pixel-font，design 决策 font-size-device-multiple、dpr-rounded-multiple 与 runtime-dpr-update）。
// 字号以设备像素计只取 12 的整数倍：倍数 N 随设备像素比取整，N = max(1, round(dpr))（正文 12N、标题 2 倍档 24N 设备像素）；
// 运行期按 devicePixelRatio 把 CSS 字号单位换算成 12N/dpr 像素，使设备像素落在 12 的整数倍上
// （DPR 1、1.25、1.5、2 下 N 为 1、1、2、2，CSS 单位分别为 12、9.6、16、12 像素，正文设备像素 12、12、24、24）。
// 纯逻辑：不依赖 DOM 与 node 模块；接线在 main.tsx。

/** 字号网格：设备像素为 12 的整数倍（正文 1 倍档、标题 2 倍档）。 */
export const PIXEL_FONT_GRID = 12
/** 入库像素字体的内部族名：与 assets/pixel/fonts.json 的 fontFamily 及 pixel.css 的 @font-face 一致。 */
export const PIXEL_FONT_FAMILY = 'Fusion Pixel 12px Prop zh-Hans'

/** 最小结构文档接口：既接收真实 Document，也便于单测传桩对象，无需类型断言。 */
export interface PixelFontDocument {
  documentElement: { style: { setProperty(name: string, value: string): void } }
}

/** CSS 字号单位（像素）= 12 × N / dpr，N = max(1, round(dpr))；dpr 为非有限数或非正数时按 1 处理。单位乘 dpr 恰为 12N。 */
export function pixelFontUnit(dpr: number): number {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1
  const steps = Math.max(1, Math.round(ratio))
  return (PIXEL_FONT_GRID * steps) / ratio
}

/** 把按 dpr 换算的字号单位写进文档根的 --pixel-font-unit（如 '9.6px'），返回单位值。 */
export function applyPixelFontScale(doc: PixelFontDocument, dpr: number): number {
  const unit = pixelFontUnit(dpr)
  doc.documentElement.style.setProperty('--pixel-font-unit', `${unit}px`)
  return unit
}

package work.keepwriting.dshanywhere.ui.theme

/**
 * 图表色阶（网页端 MODEL_INKS / view 图表类别色的原生近似对照，非品牌令牌——故留在本模块常量
 * 而不进 tokens.json；后续三端统一图表色阶时再升为共享令牌）。值照录自原 UsagePages / ViewCardView。
 */
val ModelInkPalette = listOf(
    fromRgb(0x4D6BFE), fromRgb(0xFB8C00), fromRgb(0x43A047), fromRgb(0x8E24AA), fromRgb(0x29B6F6),
    fromRgb(0xE91E63), fromRgb(0xFDD835), fromRgb(0x00ACC1), fromRgb(0xD81B60), fromRgb(0x8D6E63),
)

/** ViewCard 图表的类别配色（bar/line/donut 依次取色）。 */
val ChartCategoryPalette = listOf(
    fromRgb(0x1E88E5), fromRgb(0xE53935), fromRgb(0x43A047), fromRgb(0xFB8C00),
    fromRgb(0x8E24AA), fromRgb(0x00ACC1), fromRgb(0x6D4C41), fromRgb(0x546E7A),
)

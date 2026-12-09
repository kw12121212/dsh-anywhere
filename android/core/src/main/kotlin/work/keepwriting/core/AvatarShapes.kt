package work.keepwriting.core

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.sin

/**
 * Bot 形象头像（与网页端 DS-Bot `src/client/characters.js` / `inks.js` 及 macOS `AvatarShapes.swift` 对齐）：
 * 形象表、旧名别名、按 Bot id 取默认形象与颜色的哈希，以及把 SVG 路径解析成 100×100 坐标系折线的纯逻辑。
 * 只含数据与计算，绘制由视图层完成。形象墨色（[INKS]）是头像专用色板（与网页端 inks.js 同值），
 * 与 tokens.json 的 Bot 身份色（botColors）独立。
 */
object AvatarShapes {
    data class Eye(
        val cx: Double,
        val cy: Double,
        val width: Double,
        val height: Double,
        /** 倾斜角（度，屏幕坐标系顺时针为正）。 */
        val tilt: Double,
    )

    data class Layer(
        val path: String,
        val fill: String,
        val opacity: Double,
    )

    data class Shape(
        val id: String,
        /** viewBox 100×100 的 SVG 路径（M/l/z）。 */
        val body: String,
        /** 附加图层（如鲸鱼的白肚）。 */
        val layers: List<Layer>,
        /** 眼睛镂空位。 */
        val eyes: List<Eye>,
    )

    data class GradientStop(val offset: Double, val color: String)

    data class Ink(val light: String, val dark: String)

    data class Look(
        val shape: String,
        val color: String,
        val image: String? = null,
        val imageRef: String? = null,
    ) {
        val isGradient: Boolean get() = GRADIENTS.containsKey(color)

        fun inkHex(dark: Boolean): String = inkHex(color, dark)
    }

    data class Point(val x: Double, val y: Double)

    data class Polygon(val points: List<Point>, val closed: Boolean)

    data class PaintedLayer(val polygons: List<Polygon>, val fill: String, val opacity: Double)

    data class Geometry(
        val body: List<Polygon>,
        val layers: List<PaintedLayer>,
        val eyes: List<Polygon>,
    )

    const val VIEW_BOX_SIZE: Double = 100.0
    const val FALLBACK_SHAPE: String = "gumdrop"
    const val MAIN_LOOK_SHAPE: String = "whale"
    const val MAIN_LOOK_COLOR: String = "deepseek"

    val LEGACY_SHAPES: Set<String> = setOf("magnet", "ring", "gem")

    val ALIASES: Map<String, String> = mapOf(
        "zed" to "bear",
        "wave" to "octopus",
        "hex" to "bloom",
        "cushion" to "squircle",
        "dolphin" to "whale",
        "turtle" to "acorn",
        "crab" to "octopus",
        "puffer" to "cloud",
        "jelly" to "octopus",
        "starfish" to "star",
        "seahorse" to "whale",
    )

    val DEFAULT_SHAPES: List<String> = listOf(
        "star", "moon", "cloud", "octopus", "spark", "bear", "puppy", "sprout", "bloom", "squircle",
        "gumdrop", "peanut", "bunny", "kitty", "acorn",
    )

    val CHARACTER_COLORS: List<String> = listOf(
        "black", "brown", "red", "orange", "yellow", "green", "cyan", "blue", "violet", "magenta", "gray", "aurora",
    )

    val GRADIENT_START = Point(18.0, 10.0)
    val GRADIENT_END = Point(78.0, 92.0)

    val GRADIENTS: Map<String, List<GradientStop>> = mapOf(
        "aurora" to listOf(
            GradientStop(0.0, "#A4FFB0"),
            GradientStop(0.42, "#00F0E4"),
            GradientStop(1.0, "#2E9EF7"),
        ),
    )

    val DEFAULT_COLORS: List<String> = CHARACTER_COLORS.filter {
        it !in setOf("black", "gray", "brown") && !GRADIENTS.containsKey(it)
    }

    val INKS: Map<String, Ink> = mapOf(
        "deepseek" to Ink("#4D6BFE", "#6A84FF"),
        "charcoal" to Ink("#141416", "#F1F2F4"),
        "graphite" to Ink("#2D2D2D", "#D6D6DA"),
        "rose" to Ink("#EC2F6B", "#FF5A7A"),
        "sky" to Ink("#0AA8D6", "#2EE6E0"),
        "tangerine" to Ink("#FF6900", "#FF8A2E"),
        "cobalt" to Ink("#082DFF", "#5C78FF"),
        "black" to Ink("#000000", "#FFFFFF"),
        "brown" to Ink("#9A6B44", "#7C5332"),
        "red" to Ink("#FF3E51", "#E02135"),
        "orange" to Ink("#FF6B1A", "#FF5E00"),
        "yellow" to Ink("#FFB020", "#F59E0B"),
        "green" to Ink("#10B981", "#059669"),
        "cyan" to Ink("#06B6D4", "#0891B2"),
        "blue" to Ink("#2563EB", "#3B82F6"),
        "violet" to Ink("#8B5CF6", "#7C3AED"),
        "magenta" to Ink("#F43F85", "#E11D74"),
        "gray" to Ink("#8A8F98", "#6E737B"),
        "aurora" to Ink("#00B8D4", "#2EE6E0"),
    )

    val LEGACY_INKS: Map<String, String> = mapOf(
        "kimi" to "charcoal",
        "zai" to "graphite",
        "minimax" to "rose",
        "stepfun" to "sky",
        "mimo" to "tangerine",
        "qwen" to "cobalt",
    )

    val ALL_SHAPES: List<Shape> = listOf(
        Shape(
            id = "whale",
            body = "M65.3 20.9l5.1 .1 4.8 .9 4.8 1.7 4.3 2.3 3.8 3.1 3 3.4 2.3 3.8 1.6 4.3 .9 4.3 0 4.8-.8 4.8-1.4 4.3-2.3 4.3-3.2 4.3-3.4 3.3-4.3 3.1-7.2 3.5-7.6 1.7-7.2 .1-9.6-1.6-3.3-1-2.9-1.7-8.8-8.9-6-4.7-3.3-.5-7.7 1.1-4.8-.1-4.7-1.2-1.9-1.2-1-1-.5-1.5 .4-1.4 1.1-1.3 1.9-1.3 4.7-1.5 7.7-.6 1.1-.5 .7-1 0-1.4-2.8-7.2-1.2-5.3-.1-4.3 .4-1.4 .9-1.2 1.9-.2 2 1 2.2 2.3 2.2 3.4 3.2 7.6 1.9 9.7 .5-.1 1.1-7.2 1.8-4.8 3.2-5.2 3.9-4.3 4.9-3.9 5.6-2.9 5.8-1.9z",
            layers = listOf(
                Layer(
                    path = "M93.3 55.8l1-.3 .1 1.2-2.4 5.3-3.4 4.8-3.8 3.8-4.8 3.4-5.7 2.8-4.8 1.5-4.8 .4 20.1-17.4 5.2-3.7z",
                    fill = "#FFFFFF",
                    opacity = 1.0,
                ),
            ),
            eyes = listOf(Eye(72.5, 48.4, 9.3, 23.0, -15.8), Eye(85.6, 43.4, 7.0, 22.9, -21.2)),
        ),
        Shape(
            id = "star",
            body = "M40.1 4.4l1.5-.4 1.9 .1 5.2 1.1 1.9 .9 13.2 14.9 17.1-.8 5.2 1.1 1.8 .9 1.7 1.6 .7 2.4-.4 1.9-9.7 23.6 5.6 23.7 .1 1.9-.6 1.4-2.1 1.8-2.3 .5-19.9-1.8-16.6 15.5-1.9 1-1.9 .3-7-1.5-2.6-2.1-.9-2.4-2.8-24.1-16-13.6-1.1-1.5-.5-1.9 .4-1.9 1.2-1.5 18.9-13.6 7.1-24.6 1-1.7z",
            layers = emptyList(),
            eyes = listOf(Eye(53.9, 53.4, 7.2, 18.8, -10.0), Eye(65.1, 49.2, 7.2, 18.8, -10.0)),
        ),
        Shape(
            id = "moon",
            body = "M44.4 4.3l8-.1 11.7 2.5 6.6 2.6 5.6 3.8 5.6 5.7 4.4 7.1 3.1 7.9 1.5 8.5 .1 9.4-1.6 9.4-3.2 8.9-4.9 8.4-5.9 6.8-7 5.4-7.5 3.6-8 1.7-7.5-.2-10.7-2.3-5.8-2.1-5-3-5.3-4.7-4.7-6.1-3.4-7.1-1.6-6.1 .3-4.2 .5-.9 .9-.4 7.5 1.7 6.1 5.3 1.5 0 2.8-1.1 2.5-1.8 2.3-2.3 2.2-3.1 2.7-6.3 .9-7-.9-6.6-1.3-3.1-1.6-2.5-1.8-1.9-1.3-.7-2.8 .9-6.1 3.1-1.9 .4-7-1.6-.7-1.2 .1-1.9 1.1-3.7 2.2-3.8 3.9-4.8 4.3-4.1 4.6-3.2 4.7-2.5 4.7-1.7z",
            layers = emptyList(),
            eyes = listOf(Eye(61.3, 54.8, 6.9, 18.1, -10.0), Eye(72.4, 50.7, 6.9, 18.1, -10.0)),
        ),
        Shape(
            id = "cloud",
            body = "M43.6 11.6l6.7 .1 6.6 1.9 5.3 3.4 7.7 7.9 11.3 2.5 3.6 1.6 3.6 2.5 4.1 4.7 2.6 5.7 .9 6.6-1.1 6.5-1.5 3.6-1.9 2.9-4.9 5.3-17 11.4-6.8 3.5-8.9 2.8-9.5 1.3-13.1 2.5-6.5 .2-5.9-1.1-4.2-1.8-3.6-2.6-2.7-3-2.2-3.6-1.5-4.2-.7-4.1 .2-4.2 1-4.1 1.5-3.6 2.4-3.6 8.6-8.8 1.8-2.5 1.3-2.9 2.5-10.7 1.7-3.6 2.2-3.2 3.5-3.6 3.9-2.7 4.5-1.9z",
            layers = emptyList(),
            eyes = listOf(Eye(55.7, 62.2, 8.5, 20.1, -10.7), Eye(74.4, 55.5, 6.8, 20.0, -11.5)),
        ),
        Shape(
            id = "spark",
            body = "M32.9 4.3l2.9-.2 2.3 1 21.5 19.1 1.5-.7 2.4-2.3 1.9-1.1 2.3-.1 2.1 1.2 1.2 1.7 3.1 7.6 8.4 13.9 2.6 6.5 1.2 6.2-.2 7-1.6 7-3.1 6.4-4.4 5.8-5.3 4.8-6.3 3.9-6.4 2.4-7 1.4-7 .1-6.9-1.2-6.4-2.4-5.8-3.7-5-4.8-3.7-5.5-2.4-6.1-.9-4-.3-4.1 .3-4.6 .8-4.1 2.5-7 6-11 1.8-4.1 .9-3.4 3.4-21.5 1.2-2.5z",
            layers = emptyList(),
            eyes = listOf(Eye(60.7, 67.1, 8.3, 19.7, -11.2), Eye(76.9, 61.0, 6.2, 19.6, -12.1)),
        ),
        Shape(
            id = "bear",
            body = "M63.8 4.5l5.2-.4 4.9 1.4 3.9 2.8 2.9 4.4 1 3.2 .1 3.9-.5 2.7-1.7 4.4-.2 2.1 .9 2.2 3.8 4.4 2.6 3.8 1.9 3.9 1.3 3.8 1 4.4 .3 4.9-.3 4.9-1.1 4.9-2.8 7.1-4.3 6.7-5.7 5.9-6.9 4.7-7.6 3.3-7.7 1.8-8.2 .2-7.6-1.3-7.1-2.7-6.6-4.3-5.4-5.5-3.6-6.1-2.5-7.1-.8-7.1 .6-7.1 2.1-7.1-3.5-3.3-2.3-3.8-1.1-4.3 .5-5 1.3-3.2 2.5-3.3 2.9-2.2 3.8-1.5 4.4-.4 3.9 .8 3.8 2 3.2 3.3 7.1-2.9 8.2-2 1.1-.7 .9-1.3 1.3-6.1 2.2-4 3.3-3.1z",
            layers = emptyList(),
            eyes = listOf(Eye(62.1, 63.9, 9.0, 21.4, -11.5), Eye(80.4, 57.0, 6.7, 21.3, -13.3)),
        ),
        Shape(
            id = "puppy",
            body = "M48.2 13.7l4.1 0 4.3 .5 7.7 2.3 3.8-2.2 3.9-.5 3.2 .8 2.8 1.7 2.2 2.7 15 26.4 .8 4.4-.3 2.2-.9 2.2-2.6 3.1-3.8 1.9-3.8 .2-3.9-1.3-3.8 6.5-4.9 5.5-5.5 4.2-6.6 3.2-4.4 1.3-4.3 .8-5 .2-4.3-.4-4.4-1-4.4-1.6-3.8-2-3.9-2.8-.4 .8-1.4 7.1-1.2 2.2-1.9 2-2.7 1.6-2.8 .6-2.7-.1-2.7-.9-2.3-1.5-1.8-2.2-1.2-2.8-.3-2.7 5.5-34.5 1.1-3.2 1.3-1.7 1.8-1.7 4.1-1.6 5.4-7.7 3.4-3.3 3.8-2.8 4.3-2.4 4.4-1.8 4.4-1.1z",
            layers = emptyList(),
            eyes = listOf(Eye(58.0, 51.9, 8.8, 20.6, -11.1), Eye(74.8, 45.6, 6.3, 20.5, -12.6)),
        ),
        Shape(
            id = "kitty",
            body = "M62.4 4.2l1.6-.1 1.5 1.2 7.4 21.3 3.7 6.4 6.2 7.4 3.1 5.9 1.5 4.8 .7 5.3-.2 5.4-1.1 5.3-3 7.4-4.4 6.4-5.3 5.4-6.9 4.6-7.5 3.1-8 1.7-8 .2-7.4-1.4-4.3-1.5-3.7-1.8-3.8-2.5-3.1-2.7-2.7-3-2.5-3.7-1.9-3.7-1.4-4.3-.9-5.3 .1-5.8 1.4-7 1.6-4.2 2-3.8 .8-3.2 .2-20.2 1.1-1.4 1.1-.3 1.1 .3 12.2 9.7 5.9-2.5 8-2.1 3.2-1.8 2.3-2.4 8.3-16z",
            layers = emptyList(),
            eyes = listOf(Eye(59.6, 65.1, 9.4, 22.6, -11.9), Eye(77.5, 58.4, 7.0, 22.5, -14.0)),
        ),
        Shape(
            id = "bunny",
            body = "M49.3 4.4l1.5-.4 2 1.2 1.6 2.7 1.2 3.4 1.6 8.9 .2 6-.2 6.4 .6 3 2.4 2.5 5.4 3 3.4 2.4 5.1 5.5 2.4 3.9 1.7 4 1.1 4.4 .4 4.5-.5 5.9-1.6 5.5-2.8 5.4-3.6 4.5-4.6 3.8-4.9 2.7-5.5 1.7-5.9 .7-6-.5-5.4-1.7-4.9-2.5-4.7-3.7-3.8-4.5-2.7-4.9-1.8-5.5-.7-5.9 .6-6.5 1.9-5.9 3.1-5.4 4.6-5.5-.4-2-3.4-8.4-1.8-6.9-.6-6.9 .3-3 .6-2 1.3-1.4 2-.1 2.5 1.5 2.1 2.5 4 6.9 2.1 5.5 1.7 5.9 1.5 2.1 1.8-1.6 .7-2-.4-12.4 1-8.9 1.6-4.9z",
            layers = emptyList(),
            eyes = listOf(Eye(59.2, 69.2, 8.2, 19.3, -12.0), Eye(72.9, 64.0, 5.6, 19.1, -15.4)),
        ),
        Shape(
            id = "octopus",
            body = "M41.9 4.2l4.4-.2 4.5 .3 8 2 4 1.7 3.5 2.1 3.4 2.7 2.8 3 2.4 3.3 1.9 3.4 1.5 4 .8 4 .3 4-.3 4.5-.9 4-1.4 4 1.4 1.5 9.8 5.7 1.7 1.5 1.2 1.6 .9 2.3 .4 2.3-.2 2.3-.8 2.3-1.6 2.2-2.2 1.8-2.9 1.1-2.3 .1-2.2-.3-6.6-3.2 2.7 6.2 .2 4-.6 2.3-1.4 2.3-1.8 1.7-1.7 1-4 .8-4-.9-2.8-2-2.3-3.6-.3 .7 .2 5.7-1.6 3.8-1.7 1.8-2 1.3-2.6 .8-2.3 .1-3.4-.9-3-2.3-1.7-2.8-1.3-5.2-.3-.6-.6 .1-3.1 7.9-2 2.9-1.7 1.3-2.3 1-2.3 .4-2.3-.2-2.4-.8-2.4-1.7-1.7-2.3-.9-2.3-.3-2.3 .3-2.2 4.8-13.8 .4-3.4-1.2-3.4-6.9-7.9-3.4-6.4-1.2-4-.6-4 0-4 .5-4.5 1.6-5.2 2.5-5.1 3.2-4.6 4.3-4.3 5-3.7 5.3-2.7 5.7-1.9z",
            layers = emptyList(),
            eyes = listOf(Eye(53.6, 44.1, 8.6, 19.9, -10.0), Eye(71.1, 37.5, 6.1, 19.9, -10.0)),
        ),
        Shape(
            id = "sprout",
            body = "M63.2 4.1l3 .2 1.2 .8 .7 1.1 .3 1.6-.2 2.1-1.6 4.2-3.6 5-4.7 4.4-4.8 3-5.4 1.7-.3 1.1 .4 2.6 .6 .5 4.7-.1 4.3 .5 6.3 1.7 6.3 3.2 5.7 4.9 4.4 6.1 2.6 6.8 .8 7.4-1.1 7.4-2.4 6.3-3.7 5.7-4.8 5-5.7 4-6.3 2.8-6.9 1.6-6.8 .2-6.8-1-4.8-1.6-4.7-2.5-4.1-3.2-3.5-3.7-2.7-4.2-2-4.7-1.1-4.7-.4-5.3 .6-4.7 1.2-4.8 2.1-4.7 2.8-4.2 3.4-3.9 4.2-3.5 4.8-2.9 5.4-2.3 0-1.6-.2-.4-3.1 1.6-3.7 .7-3.7-.2-3.7-.9-3.1-1.5-2.6-2.1-1.4-2.4 0-2.1 .9-1.6 1.5-1.2 2.6-1 2.7-.4 5.7 .5 6.3 2.6 .3-3.1 1.3-1.9 2.1-.7 2.6 .9 4-5.7 4.4-4.5 5.1-3.3z",
            layers = emptyList(),
            eyes = listOf(Eye(59.4, 69.3, 8.7, 20.6, -11.1), Eye(75.5, 63.2, 6.3, 20.6, -12.6)),
        ),
        Shape(
            id = "bloom",
            body = "M45 4.1l3-.1 2.9 .4 2.9 .9 2.8 1.5 2.4 1.9 2.1 2.3 3 5.3 4-1.3 4.6-.4 4.6 .9 4 2 3.7 3.3 2.7 4 1.5 4.6 .4 4.6-.7 4.6-1.9 4.6-2.2 3.3-4.1 3.6-.5 1.1 3.1 4.1 1.6 2.8 1.2 3.5 .6 3.4-.1 4.1-.8 3.4-1.4 3.5-1.9 2.9-2.3 2.5-2.8 2-3 1.5-2.8 .9-3.5 .3-2.8-.2-6.4-2-2.8 4.9-4.1 3.9-5.1 2.5-5.8 .8-4-.6-4-1.7-3.5-2.6-2.5-3.1-2.3-4.6-.9-4.6 .3-5.1 1.4-4.6-6.3-2.6-2.7-2-2.2-2.3-1.8-2.9-1.2-2.9-.8-3.4-.2-3.5 .4-3.4 1.1-3.5 1.8-3.4 2.2-2.9 2.8-2.4 2.9-1.7 3.4-1.2 4.1-.5 .3-.5-.9-5.2 .3-4.6 1.3-4.6 2.4-4.1 2.6-2.8 3.1-2.3 3.5-1.5z",
            layers = emptyList(),
            eyes = listOf(Eye(54.2, 55.2, 8.0, 18.1, -10.0), Eye(69.4, 49.5, 5.1, 18.1, -10.0)),
        ),
        Shape(
            id = "acorn",
            body = "M47.6 4l2.1 .6 1.3 1.5 .4 1.5-.4 5.2 .3 .3 8.8-.1 7.7 1 7.3 2.1 5.7 2.9 3.6 2.9 2.6 3 1.8 3.4 .9 3.7 0 4.1-1 3.6-1.7 2.2-3.9 3 2.9 8.3 .9 8.3-.9 8.3-2.7 7.7-4.2 6.8-2.9 3.1-3.2 2.6-6.7 3.8-3.7 1.2-4.1 .8-7.2 0-7.3-1.7-7-3.6-5.9-5.1-4.8-6.3-3.3-7.3-1.8-7.7-.1-8.3-4.5-1.5-2.6-1.7-2.6-4.1-1.1-4.1 0-4.2 1.2-4.1 2.2-4.1 2.8-3.7 5.2-4.6 6.3-3.8 7.2-3.2 8.3-2.3 .9-8.3 1.2-1.4z",
            layers = emptyList(),
            eyes = listOf(Eye(63.6, 63.3, 9.6, 22.7, -11.9), Eye(79.5, 57.3, 6.5, 22.5, -15.5)),
        ),
        Shape(
            id = "squircle",
            body = "M54.5 4.2l3.9-.2 3.7 .3 11.6 2.7 3.1 1.6 2.8 1.9 2.6 2.7 2.2 3.1 2.4 4.8 1.9 5.8 3.7 19.4 .8 11.1-.4 4.7-1 4.7-1.3 3.5-1.8 3.4-4.8 5.8-6.4 4.7-8 4-14.2 5.3-9.5 2.2-7.4 .1-10.5-2.2-5.3-2.5-4.3-3.7-3.3-4.8-2.7-6.3-2.4-9.5-2.8-17.9-.2-7.8 1.3-7.9 2.2-5.3 2.8-4.2 4.1-4.2 4.3-3.1 6.3-3.4 11.6-4.6 7.9-2.7z",
            layers = emptyList(),
            eyes = listOf(Eye(52.6, 52.4, 8.4, 22.1, -10.0), Eye(67.3, 46.9, 8.4, 22.1, -10.0)),
        ),
        Shape(
            id = "gumdrop",
            body = "M38.7 4.5l4.4-.5 4.6 .8 4.1 1.9 3.7 3.2 23.2 36.6 2.3 5 1.4 5.1 .7 6.4-.7 6.4-1.8 6.1-3.1 5.7-4.1 5.1-5.2 4.2-5.8 3.1-6 1.8-6.4 .6-6.4-.6-6-1.8-5.9-3.1-5.1-4.2-4.1-5.1-3-5.4-1.9-6.4-.7-6 .5-5.9 9-41.6 2-4.1 2.6-3.2 3.4-2.5z",
            layers = emptyList(),
            eyes = listOf(Eye(52.1, 40.3, 9.7, 22.9, -15.2), Eye(64.8, 35.6, 6.3, 23.0, -27.0)),
        ),
        Shape(
            id = "peanut",
            body = "M43.5 4l6.6 .7 5.8 2.2 5.4 3.8 4.1 4.7 2 3.8 1.4 4.3 1.3 11.9 1 4.3 1.6 3.8 5.8 10.5 1.4 3.8 .8 4.3 .1 6.2-1 5.7-2.1 5.5-3.2 4.9-4.1 4.3-4.8 3.4-5.6 2.4-5.7 1.3-6.1 .1-5.8-1.1-5.7-2.2-4.7-3.1-4.3-4.1-3.3-4.8-2.5-5.7-1.2-5.7-.1-6.7 1.7-9 .4-4.3-.5-4.7-2.5-9.6-.6-3.8 .2-5.2 1.2-5.2 1.5-3.4 2.2-3.3 2.5-2.9 2.8-2.3 3.4-2.1 3.4-1.4 3.8-.9z",
            layers = emptyList(),
            eyes = listOf(Eye(50.9, 31.5, 8.7, 20.5, -11.9), Eye(64.2, 26.5, 5.7, 20.3, -16.3)),
        ),
        Shape(
            id = "saucer",
            body = "M45 22.7l6.7 .1 6.7 1.9 4.3 2.5 3.5 3.1 2.8 3.5 2.5 4.5 6.8 .9 5.6 1.2 4.5 1.6 3.5 2.1 2.8 2.8 1.3 3.5-.5 3.5-2 3.5-2.6 2.8-3.5 2.8-4.5 2.8-5.1 2.6-12 4.4-13.6 3.1-13.6 1.5-12.6-.3-5.5-.7-5-1.2-4.1-1.6-3.5-2-2.8-3.1-1.1-3 .5-3.5 2-3.6 2.7-3 3.7-2.9 10.3-5.6 .7-5.1 1.5-4.5 2.6-4.5 3.1-3.5 3-2.4 3.5-2 3.5-1.4z",
            layers = emptyList(),
            eyes = listOf(Eye(53.6, 45.0, 7.8, 18.4, -14.5), Eye(66.2, 40.3, 5.0, 18.3, -25.1)),
        ),
        Shape(
            id = "beacon",
            body = "M40 4.1l2.7 0 2.5 .9 2 1.7 1.1 2.1 .5 2-.2 2.1-2.1 4.1-.4 1.6 1.5 7.7 9-3.1 4.1-.2 18.5 4 3.1 1.6 2.4 2.3 1.3 2.1 .9 2.6 5.8 33.4-.4 3.1-1.3 3.1-2 2.5-2.6 1.9-41.7 15.7-4.1 .7-19.6-4-3.5-1.9-2.5-2.5-1.2-2.1-.8-2.6-5.7-32.9 .4-3.1 1-2.7 1.7-2.5 2.4-1.9 28.4-10.9-1.5-9.3-.7-1-3.5-3.3-.9-1.9-.4-2 .5-2.6 1.1-2.1 1.7-1.5z",
            layers = emptyList(),
            eyes = listOf(Eye(55.5, 65.3, 8.4, 22.1, -10.0), Eye(74.2, 58.3, 8.4, 22.1, -10.0)),
        ),
        Shape(
            id = "pebbles",
            body = "M47.3 4.5l2.7-.4 2.7 .1 13.7 3 4.3 2.1 3.3 3.4 1.3 2.2 1 2.8 2 12-.5 4.3-3.1 7.7 .2 .5 8.4 1.9 2.7 1 3.3 2.1 2.7 2.8 2.4 4.3 1.4 6.5 .1 4.4-.8 3.8-1.3 2.7-2 2.8-2.4 2.2-2.7 1.6-45.5 17-3.3 .6-3.2-.2-19.2-4.2-4.9-2.8-3.4-3.8-1.9-4.4-1.3-7.7 .2-3.2 .8-2.8 1.3-2.7 2-2.7 3.2-2.8 7.9-3.8 2.5-2.2-.4-1.6-5.4-6.1-1.8-3.8-2.3-12.5 .2-3.3 .7-2.7 2.6-4.4 2.2-2 2.2-1.4z",
            layers = emptyList(),
            eyes = listOf(Eye(51.2, 34.1, 6.9, 18.1, -10.0), Eye(66.4, 28.4, 6.9, 18.1, -10.0)),
        ),
        Shape(
            id = "plus",
            body = "M44.6 4.3l3.3-.1 11.9 2.5 2.5 1.3 1.3 1.4 .7 1.6 2.1 11.4 4.1-1.2 2.1 0 12.3 2.6 2.8 1.6 1.2 1.5 .7 1.5 3.8 21.6-.5 3.1-1 1.5-1.3 1.3-17 6.6 3.4 20.4-.4 2.5-1.2 2.1-2.3 1.6-19 6.9-2-.2-11.9-2.5-2.5-1.3-1.3-1.4-.7-1.6-2.1-11.4-4.1 1.2-2.1 0-12.3-2.6-2.8-1.6-1.2-1.5-.7-1.5-3.8-21.6 .5-3.1 1-1.5 1.3-1.3 17-6.6-3.4-20.4 .2-2 1.1-2.2 2.6-2z",
            layers = emptyList(),
            eyes = listOf(Eye(54.5, 53.1, 6.1, 15.9, -10.0), Eye(64.5, 49.4, 6.1, 15.9, -10.0)),
        ),
        Shape(
            id = "magnet",
            body = "M71.9 4.2l1.2-.2 12.1 2.6 .5 .3 .6 1 6.2 35.6 .6 5.8-.1 5.7-.7 5.8-1.5 5.7-2.2 5.8-4.2 7.3-5.5 6.5-6.5 5-7.1 3.4-6.3 1.3-6.3 0-15.2-3.1-5.2-1.8-5.2-3-4.6-4.1-4-5.2-2.9-5.8-2.4-7.8-6.4-36.2 25-9.5 13.1 2.9 .5 .9 6.3 35.3 1.8-3.9 .5-4.7-6.3-36.1 .4-.6z",
            layers = emptyList(),
            eyes = listOf(Eye(59.6, 82.1, 6.1, 15.9, -10.0), Eye(72.0, 77.5, 6.1, 15.9, -10.0)),
        ),
        Shape(
            id = "ring",
            body = "M48.1 4.3l8-.1 7.8 1.8 7.3 3.5 6.7 5.4 5.2 6.7 4.1 8.3 2.3 8.9 .7 9-1 9.5-2.5 8.9-4.1 8.3-5.3 7.3-6.6 6.1-7.3 4.5-7.8 2.7-8.4 .9-7.2-.8-7.3-2.5-6.7-4.1-5.6-5.3-4.5-6.5-3.5-7.8-2-8.4-.6-8.4 .9-8.9 2.2-8.4 3.5-7.8 4.9-7.2 5.8-6.1 6.3-4.5 7.1-3.3zM50.5 33.8l2.3-.3 1.7 .4 1.6 1.1 2 2.2 1.3 2.8 .8 2.7 .4 3.4-.1 3.3-1.4 6.2-3 5.6-2.2 2.4-2.2 1.6-2.3 1-2.2 .3-1.7-.4-1.6-1.1-2.8-3.7-1.5-5.2-.1-5.5 1.2-5.6 2.4-5 3.6-4z",
            layers = emptyList(),
            eyes = listOf(Eye(56.2, 84.6, 5.3, 13.3, -6.8), Eye(71.7, 78.8, 5.1, 13.4, -6.5)),
        ),
        Shape(
            id = "gem",
            body = "M57 9.3l2.9-.4 14.9 3.5 19.6 14.1 1 1.4 .6 1.6-.5 2.6-27.1 56.5-1.6 1.8-2.1 .7-15.9-3.4-42.9-30.7-1.3-1.6-.6-1.6 .5-2.6 12-25.2 1.1-1.5 1.5-1z",
            layers = emptyList(),
            eyes = listOf(Eye(51.4, 42.9, 6.7, 17.7, -10.0), Eye(66.1, 37.4, 6.7, 17.7, -10.0)),
        ),
    )

    val ALL: Map<String, Shape> = ALL_SHAPES.associateBy { it.id }

    val ORDERED_IDS: List<String> = ALL_SHAPES.map { it.id }

    val PICKER_SHAPES: List<String> = ORDERED_IDS.filter { it !in LEGACY_SHAPES }

    // ---- 颜色与形象解析 ----

    fun isHexColor(color: String?): Boolean {
        if (color == null || color.length != 7 || color[0] != '#') return false
        for (i in 1 until 7) {
            val c = color[i]
            val hex = c in '0'..'9' || c in 'a'..'f' || c in 'A'..'F'
            if (!hex) return false
        }
        return true
    }

    fun isValidColor(color: String?): Boolean = isHexColor(color) || (color != null && INKS.containsKey(color))

    fun inkName(color: String?): String {
        if (color == null) return "gray"
        if (INKS.containsKey(color)) return color
        return LEGACY_INKS[color] ?: "gray"
    }

    fun inkHex(color: String?, dark: Boolean): String {
        if (color == null) return grayInk(dark)
        if (isHexColor(color)) return color
        val ink = INKS[inkName(color)] ?: return grayInk(dark)
        return if (dark) ink.dark else ink.light
    }

    private fun grayInk(dark: Boolean): String {
        val gray = INKS["gray"] ?: return if (dark) "#6E737B" else "#8A8F98"
        return if (dark) gray.dark else gray.light
    }

    fun resolveShape(id: String?): String? {
        if (id == null) return null
        if (ALL.containsKey(id)) return id
        return ALIASES[id] ?: id
    }

    fun hasShape(id: String?): Boolean {
        val resolved = resolveShape(id) ?: return false
        return ALL.containsKey(resolved)
    }

    fun shapeId(id: String?): String {
        val resolved = resolveShape(id)
        return if (resolved != null && ALL.containsKey(resolved)) resolved else FALLBACK_SHAPE
    }

    fun shape(id: String?): Shape = ALL[shapeId(id)] ?: ALL[FALLBACK_SHAPE] ?: ALL_SHAPES.first()

    // ---- 默认形象与颜色（与网页端 JS 32 位哈希逐步等价）----

    /** FNV-1a：按 UTF-16 码元逐个异或后做 32 位无符号相乘（返回无符号 32 位值放在 Long 里）。 */
    fun fnv1a(text: String): Long {
        var value = 2166136261L
        for (i in 0 until text.length) {
            val unit = text[i].code.toLong()
            value = ((value xor unit) * 16777619L) and 0xFFFFFFFFL
        }
        return value
    }

    /** 按 Bot id 取默认形象（与网页端 defaultShape 同一摘要取模）。 */
    fun defaultShape(botId: String): String {
        var value = fnv1a(botId).toInt()
        value = (value xor (value ushr 16)) * 73244475
        value = (value xor (value ushr 13)) * 0xC2B2AE35.toInt()
        val unsigned = (value xor (value ushr 16)).toLong() and 0xFFFFFFFFL
        val index = (unsigned % DEFAULT_SHAPES.size).toInt()
        return DEFAULT_SHAPES[index]
    }

    /** 按 Bot id 取默认颜色（与网页端 defaultColor 同一摘要取整）。 */
    fun defaultColor(botId: String): String {
        val colors = DEFAULT_COLORS
        val t = (fnv1a(botId).toInt() + 1831565813)
        var n = (t xor (t ushr 15)) * (t or 1)
        n = (n + ((n xor (n ushr 7)) * (n or 61))) xor n
        val unsigned = (n xor (n ushr 14)).toLong() and 0xFFFFFFFFL
        val index = ((unsigned.toDouble() / 4294967296.0) * colors.size).toInt().coerceIn(0, colors.lastIndex)
        return colors[index]
    }

    /**
     * 与网页端 `lookOf` 同一决策：形象取已设值（含别名），否则按 id 取默认，无 id 用兜底；
     * 颜色取有效的已设值，否则按 id 取默认，无 id 为 black；同时透传内嵌照片与 imageRef。
     */
    fun lookOf(botId: String?, avatar: Json.Value.Object?, color: String?): Look {
        val hasId = !botId.isNullOrEmpty()
        val stored = resolveShape(avatar?.nonEmptyStr("shape"))
        val resolvedShape = when {
            stored != null && hasShape(stored) -> shapeId(stored)
            hasId -> defaultShape(botId!!)
            else -> FALLBACK_SHAPE
        }
        val resolvedColor = when {
            color != null && isValidColor(color) -> color
            hasId -> defaultColor(botId!!)
            else -> "black"
        }
        return Look(
            shape = resolvedShape,
            color = resolvedColor,
            image = avatar?.nonEmptyStr("image"),
            imageRef = avatar?.nonEmptyStr("imageRef"),
        )
    }

    /** 从 Bot 原始对象解析外观（兼容新形态 `avatar` 与旧形态 `look`）。 */
    fun lookOf(botRaw: Json.Value.Object?): Look {
        val avatarObj = (botRaw?.members?.get("avatar") as? Json.Value.Object)
            ?: (botRaw?.members?.get("look") as? Json.Value.Object)
        return lookOf(
            botId = botRaw?.nonEmptyStr("id"),
            avatar = avatarObj,
            color = botRaw?.nonEmptyStr("color") ?: avatarObj?.nonEmptyStr("color"),
        )
    }

    // ---- 几何 ----

    fun geometry(shapeId: String?): Geometry {
        val def = shape(shapeId)
        return Geometry(
            body = polygons(def.body),
            layers = def.layers.map { PaintedLayer(polygons(it.path), it.fill, it.opacity) },
            eyes = def.eyes.map { eyePolygon(it) },
        )
    }

    /** 解析 M/m/L/l/z/Z SVG 路径为折线点集。 */
    fun polygons(path: String): List<Polygon> {
        val toks = tokens(path)
        val out = mutableListOf<Polygon>()
        var points = mutableListOf<Point>()
        var current = Point(0.0, 0.0)
        var command = 'l'

        fun close(closed: Boolean) {
            if (points.isNotEmpty()) {
                out.add(Polygon(points, closed))
                current = points[0]
                points = mutableListOf()
            }
        }

        var i = 0
        while (i < toks.size) {
            val tok = toks[i]
            if (tok is PathToken.Cmd) {
                i += 1
                val letter = tok.letter
                if (letter == 'z' || letter == 'Z') {
                    close(closed = true)
                } else {
                    if (letter == 'M' || letter == 'm') close(closed = false)
                    command = letter
                }
                continue
            }
            if (i + 1 >= toks.size) break
            val a = (toks[i] as? PathToken.Num)?.value ?: break
            val b = (toks[i + 1] as? PathToken.Num)?.value ?: break
            i += 2
            when (command) {
                'M' -> {
                    current = Point(a, b)
                    command = 'l'
                }
                'm' -> {
                    current = Point(current.x + a, current.y + b)
                    command = 'l'
                }
                'L' -> {
                    current = Point(a, b)
                }
                else -> {
                    current = Point(current.x + a, current.y + b)
                }
            }
            points.add(current)
        }
        close(closed = false)
        return out
    }

    private sealed interface PathToken {
        data class Cmd(val letter: Char) : PathToken
        data class Num(val value: Double) : PathToken
    }

    private fun tokens(path: String): List<PathToken> {
        val out = mutableListOf<PathToken>()
        var i = 0
        val n = path.length
        while (i < n) {
            val ch = path[i]
            if (ch.isLetter()) {
                out.add(PathToken.Cmd(ch))
                i += 1
                continue
            }
            val start = i
            if (ch == '-' || ch == '+') i += 1
            var seenDot = false
            while (i < n) {
                val c = path[i]
                if (c in '0'..'9') {
                    i += 1
                } else if (c == '.' && !seenDot) {
                    seenDot = true
                    i += 1
                } else {
                    break
                }
            }
            val value = if (i > start) path.substring(start, i).toDoubleOrNull() else null
            if (value != null) {
                out.add(PathToken.Num(value))
            } else {
                i = start + 1
            }
        }
        return out
    }

    fun eyePolygon(eye: Eye, segments: Int = 8): Polygon {
        val steps = max(segments, 1)
        val radius = eye.width / 2.0
        val half = max(eye.height / 2.0 - radius, 0.0)
        val radians = eye.tilt * PI / 180.0
        val cosT = cos(radians)
        val sinT = sin(radians)
        val pts = ArrayList<Point>((steps + 1) * 2)
        for (i in 0..steps) {
            val angle = -i.toDouble() * PI / steps.toDouble()
            pts.add(capsulePoint(radius * cos(angle), -half + radius * sin(angle), cosT, sinT, eye))
        }
        for (i in 0..steps) {
            val angle = PI - i.toDouble() * PI / steps.toDouble()
            pts.add(capsulePoint(radius * cos(angle), half + radius * sin(angle), cosT, sinT, eye))
        }
        return Polygon(pts, closed = true)
    }

    fun contains(point: Point, polygons: List<Polygon>): Boolean {
        var inside = false
        for (polygon in polygons) {
            val pts = polygon.points
            if (pts.size < 3) continue
            var j = pts.size - 1
            for (i in pts.indices) {
                val a = pts[i]
                val b = pts[j]
                if ((a.y > point.y) != (b.y > point.y)) {
                    val cross = a.x + (point.y - a.y) / (b.y - a.y) * (b.x - a.x)
                    if (point.x < cross) inside = !inside
                }
                j = i
            }
        }
        return inside
    }

    fun eyesInsideBody(shapeId: String): Boolean {
        val g = geometry(shapeId)
        return g.eyes.all { eye -> eye.points.all { contains(it, g.body) } }
    }

    private fun capsulePoint(x: Double, y: Double, cosT: Double, sinT: Double, eye: Eye): Point =
        Point(x * cosT - y * sinT + eye.cx, x * sinT + y * cosT + eye.cy)

    private fun Json.Value.Object.nonEmptyStr(key: String): String? =
        (members[key] as? Json.Value.StringValue)?.value?.takeIf { it.isNotEmpty() }
}

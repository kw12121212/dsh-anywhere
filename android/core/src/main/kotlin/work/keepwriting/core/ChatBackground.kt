package work.keepwriting.core

/**
 * 聊天背景（dsbot043-appearance）：解码 bots/rooms 条目的 background 与团队背景
 * （prefs.appearance.background），派生渲染参数与摘要，并构造手机端允许的
 * set-chat-background 请求体（颜色/渐变/清除；图片与微调仅电脑，设计决策 phone-background-write）
 * 与 background-picture 只读应答解码。形态与取值范围复刻 DS-Bot 0.4.3
 * src/shared/appearance.js（cleanBackground/THEME 公共参数）与 src/host/appearance.js
 * （setChatBackground/readPicture），tech/dsbot-api 的 appearance-043。
 * 网页端三层绘制（paint → 变暗遮罩 → 主题色 surface% 遮罩）的参数全部由 Background 携带，
 * UI 层按此复刻即得一致视觉。所有解码对缺失与类型不符容错，不抛异常。
 */
object ChatBackground {
    /** shared/appearance.js BLUR：0–40 整数（0 不落盘）。 */
    const val BLUR_MAX = 40

    /** DIM：0–80 整数（0 不落盘）。 */
    const val DIM_MAX = 80

    /** SURFACE：70–100 整数（缺省 88）。 */
    const val SURFACE_MIN = 70
    const val SURFACE_MAX = 100
    const val SURFACE_DEFAULT = 88

    /** 渐变角度：0–359 整数（缺省 180）。 */
    const val ANGLE_MAX = 359
    const val ANGLE_DEFAULT = 180

    /** 图片 id：64 位小写 hex（内容 sha256）；fit：cover|contain|tile（缺省 cover，不落盘）。 */
    val IMAGE_ID = Regex("^[0-9a-f]{64}$")
    val FITS = listOf("cover", "contain", "tile")

    const val SET = "set-chat-background"
    const val PICTURE = "background-picture"

    sealed interface Kind {
        data class Color(val color: Int) : Kind

        data class Gradient(val from: Int, val to: Int, val angle: Int) : Kind

        data class Image(val id: String, val fit: String) : Kind
    }

    /**
     * 一份背景：kind 与三个公共参数（blur/dim 像素与百分比、surface 主题面色不透明度百分比；
     * 服务端 0 值不落盘，这里以 0 表示无）。surface null 表示用缺省 88。
     */
    data class Background(val kind: Kind, val blur: Int = 0, val dim: Int = 0, val surface: Int? = null)

    /** background-picture 应答：{id, mime, image:dataURL}。 */
    data class Picture(val id: String, val mime: String, val image: String)

    private fun Json.Value.Object.str(k: String): String? = (members[k] as? Json.Value.StringValue)?.value
    private fun Json.Value.Object.intIn(k: String, range: IntRange): Int? =
        (members[k] as? Json.Value.NumberValue)?.raw?.toIntOrNull()?.takeIf { it in range }

    /**
     * 解码一份 background；形态不符（kind 未知、颜色非 #rrggbb、图片 id 非法）返回 null——
     * 与网页端 readAppearance 丢弃不可用字段的取向一致，坏背景当作未设置。
     */
    fun decode(raw: Json.Value.Object?): Background? {
        raw ?: return null
        val kind = when (raw.str("kind")) {
            "color" -> Kind.Color(TeamPrefs.hexOrNull(raw.str("color") ?: return null) ?: return null)
            "gradient" -> Kind.Gradient(
                TeamPrefs.hexOrNull(raw.str("from") ?: return null) ?: return null,
                TeamPrefs.hexOrNull(raw.str("to") ?: return null) ?: return null,
                raw.intIn("angle", 0..ANGLE_MAX) ?: ANGLE_DEFAULT,
            )
            "image" -> {
                val id = raw.str("image")?.takeIf { IMAGE_ID.matches(it) } ?: return null
                Kind.Image(id, raw.str("fit")?.takeIf { it in FITS } ?: "cover")
            }
            else -> return null
        }
        return Background(
            kind = kind,
            blur = raw.intIn("blur", 0..BLUR_MAX) ?: 0,
            dim = raw.intIn("dim", 0..DIM_MAX) ?: 0,
            surface = raw.intIn("surface", SURFACE_MIN..SURFACE_MAX),
        )
    }

    /** 聊天自身背景：state.bots[state] 或 state.rooms[roomId] 条目的 background。 */
    fun own(state: Json.Value.Object?, botId: String?, roomId: String?): Background? {
        val list = if (roomId != null) state?.members?.get("rooms") else state?.members?.get("bots")
        val wanted = roomId ?: botId ?: return null
        val entries = (list as? Json.Value.Array)?.items ?: return null
        val entry = entries.firstOrNull {
            val o = it as? Json.Value.Object
            (o?.members?.get("id") as? Json.Value.StringValue)?.value == wanted
        } as? Json.Value.Object ?: return null
        return decode(entry.members["background"] as? Json.Value.Object)
    }

    /** 团队背景：state.prefs.appearance.background。 */
    fun team(state: Json.Value.Object?): Background? {
        val prefs = state?.members?.get("prefs") as? Json.Value.Object ?: return null
        val appearance = prefs.members["appearance"] as? Json.Value.Object ?: return null
        return decode(appearance.members["background"] as? Json.Value.Object)
    }

    /** 生效背景：聊天自身优先，未设置时跟随团队；都无返回 null（不渲染任何背景层）。 */
    fun effective(state: Json.Value.Object?, botId: String?, roomId: String?): Background? =
        own(state, botId, roomId) ?: team(state)

    /**
     * 远端是否支持聊天背景（0.4.3）：沿用 dsbot043-attachments 的 0.4.3 标识——
     * state 顶层 imageLimits 始终下发（0.3.10 无此键）。
     */
    fun isSupported(state: Json.Value.Object?): Boolean = state?.members?.get("imageLimits") is Json.Value.Object

    /** 背景摘要（详情页当前值行）：颜色显示 hex、渐变与图片显示形态；null 由调用方显示「跟随团队」。 */
    fun summary(background: Background): String = when (val k = background.kind) {
        is Kind.Color -> I18n.tr("颜色 ${"#%06x".format(k.color)}", "Color ${"#%06x".format(k.color)}")
        is Kind.Gradient -> I18n.tr("渐变 ${"#%06x".format(k.from)}→${"#%06x".format(k.to)}", "Gradient ${"#%06x".format(k.from)}→${"#%06x".format(k.to)}")
        is Kind.Image -> I18n.tr("图片（${fitLabel(k.fit)}）", "Picture (${fitLabel(k.fit)})")
    }

    fun fitLabel(fit: String): String = when (fit) {
        "contain" -> I18n.tr("完整显示", "Contain")
        "tile" -> I18n.tr("平铺", "Tile")
        else -> I18n.tr("填满", "Cover")
    }

    /** 本地校验 #rrggbb（trim 后，大小写均可）；非法返回 null。 */
    fun parseHex(input: String): Int? = TeamPrefs.hexOrNull(input.trim())

    /** 本地校验渐变角度（0–359 整数）；非法返回 null。 */
    fun parseAngle(input: String): Int? = input.trim().toIntOrNull()?.takeIf { it in 0..ANGLE_MAX }

    /**
     * CSS linear-gradient 角度 → 画布端点（0° 向上、顺时针增大；0,0 为左上角）。
     * 梯线长度 = |w·sin| + |h·cos|，端点为中心 ±（长度/2）·(sin, -cos)——与浏览器一致。
     */
    fun gradientEnds(angle: Int, width: Double, height: Double): DoubleArray {
        val rad = Math.toRadians(angle.toDouble())
        val dx = Math.sin(rad)
        val dy = -Math.cos(rad)
        val half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2.0
        val cx = width / 2.0
        val cy = height / 2.0
        return doubleArrayOf(cx - half * dx, cy - half * dy, cx + half * dx, cy + half * dy)
    }

    /** background-picture 应答：{id, mime, image:dataURL}（image 须为 data:image/…;base64, 前缀）；不符返回 null。 */
    fun decodePicture(value: Json.Value?): Picture? {
        val o = value as? Json.Value.Object ?: return null
        val id = o.str("id")?.takeIf { IMAGE_ID.matches(it) } ?: return null
        val mime = o.str("mime")?.takeIf { it.startsWith("image/") } ?: return null
        val image = o.str("image") ?: return null
        if (DATA_URL_PREFIX.find(image) == null) return null
        return Picture(id, mime, image)
    }

    private val DATA_URL_PREFIX = Regex("^data:image/[a-z0-9.+-]+;base64,")

    /** 请求体（set-chat-background 契约：{botId|roomId, background|null}；background 只发改动后的完整值）。 */
    object Requests {
        private fun q(s: String) = JsonString.of(s)
        private fun hexColor(v: Int) = q("#%06x".format(v))

        fun color(color: Int, blur: Int = 0, dim: Int = 0): String =
            """{"kind":"color","color":${hexColor(color)}""" + extras(blur, dim)

        fun gradient(from: Int, to: Int, angle: Int, blur: Int = 0, dim: Int = 0): String =
            """{"kind":"gradient","from":${hexColor(from)},"to":${hexColor(to)},"angle":$angle""" + extras(blur, dim)

        private fun extras(blur: Int, dim: Int): String =
            (if (blur > 0) ""","blur":$blur""" else "") + (if (dim > 0) ""","dim":$dim""" else "") + "}"

        /** 组装完整请求体；backgroundJson 传 null 表示清除（跟随团队）。 */
        fun setChat(botId: String?, roomId: String?, backgroundJson: String?): String {
            val owner = if (roomId != null) """"roomId":${q(roomId)}""" else """"botId":${q(botId ?: return "")}"""
            return "{$owner," + """"background":${backgroundJson ?: "null"}}"""
        }

        fun picture(id: String): String = """{"id":${q(id)}}"""
    }
}

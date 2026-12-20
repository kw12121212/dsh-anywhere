package work.keepwriting.core

/**
 * 小人的外观派生与保留槽位的调色板替换（model-appearance-from-atlas）。
 * 对齐 Electron src/main/scene/appearance.ts。
 *
 * 外观一律按帧清单的 derivation 派生，场景规格不重复定义。哈希算法、编码、各维度的位段与归约、
 * 服装与道具的来源与匹配方式都读帧清单登记的取值；parseAtlas 已经拒绝过实现没支持的取值，
 * 这里再核一次，清单换了取值而绕过解析时同样是硬失败（pixel-manifest-rule-fields-consumed）。
 * 纯 JVM，零 android.*、零 javax.imageio；不读墙钟与随机数。
 */

data class PixelAppearance(
    val hair: String,
    val skin: String,
    val body: String,
    val outfit: String,
    val prop: String?
)

private const val FNV_OFFSET_BASIS: Long = 0x811c9dc5L
private const val FNV_PRIME: Long = 0x01000193L
private const val UINT32_MASK: Long = 0xFFFFFFFFL

/**
 * 把字符串按 UTF-8 编码成字节；孤立代理项写成 U+FFFD（EF BF BD），与 JS TextEncoder 一致。
 * （Kotlin/JVM 的默认 UTF-8 编码器把孤立代理项写成问号，这里不用它。）
 */
private fun utf8Bytes(text: String): ByteArray {
    val out = java.io.ByteArrayOutputStream(text.length)
    var index = 0
    while (index < text.length) {
        val codePoint = Character.codePointAt(text, index)
        index += Character.charCount(codePoint)
        when {
            // codePointAt 只在代理项落单时返回它本身：按 U+FFFD 写出。
            codePoint in 0xD800..0xDFFF -> {
                out.write(0xEF)
                out.write(0xBF)
                out.write(0xBD)
            }
            codePoint < 0x80 -> out.write(codePoint)
            codePoint < 0x800 -> {
                out.write(0xC0 or (codePoint shr 6))
                out.write(0x80 or (codePoint and 0x3F))
            }
            codePoint < 0x10000 -> {
                out.write(0xE0 or (codePoint shr 12))
                out.write(0x80 or ((codePoint shr 6) and 0x3F))
                out.write(0x80 or (codePoint and 0x3F))
            }
            else -> {
                out.write(0xF0 or (codePoint shr 18))
                out.write(0x80 or ((codePoint shr 12) and 0x3F))
                out.write(0x80 or ((codePoint shr 6) and 0x3F))
                out.write(0x80 or (codePoint and 0x3F))
            }
        }
    }
    return out.toByteArray()
}

/**
 * FNV-1a 32 位（帧清单 character.derivation.hash）：对 UTF-8 字节逐个异或后乘以 FNV 素数，按 32 位回绕。
 * 返回 0 到 2^32-1 的无符号值（用 Long 承接）。
 */
fun fnv1a32(text: String): Long {
    var hash = FNV_OFFSET_BASIS
    for (byte in utf8Bytes(text)) {
        hash = hash xor (byte.toLong() and 0xFFL)
        hash = (hash * FNV_PRIME) and UINT32_MASK
    }
    return hash
}

private fun supported(actual: String, expected: String, what: String) {
    if (actual != expected) throw AtlasError("帧清单的 $what 取值为 $actual，实现只支持 $expected")
}

private fun dimensionVariant(derivation: AtlasDerivation, name: String, hash: Long): String {
    val dimension = derivation.dimensions[name] ?: throw AtlasError("帧清单没有登记 $name 维度")
    supported(dimension.reduce, "modulo", "character.derivation.dimensions.$name.reduce")
    if (dimension.bits > 30 || dimension.bits < 1) {
        throw AtlasError("帧清单的 $name 维度位数 ${dimension.bits} 超出实现支持的范围")
    }
    // JS 的 >>> 按位移数的 32 位余数移位，这里按同样的 32 位语义取位段。
    val index = (hash.toInt() ushr (dimension.offset and 31)) and ((1 shl dimension.bits) - 1)
    return dimension.variants[index % dimension.variants.size]
}

/** keyword-contains：按规则顺序取第一条有任一取值包含任一关键词的规则；包含是逐字符的子串判定。 */
private fun matchKeyword(rule: KeywordMatching, kind: String, values: List<String>): String? {
    supported(rule.match, "keyword-contains", "character.derivation.$kind.match")
    for (candidate in rule.rules) {
        if (values.any { value -> candidate.keywords.any { keyword -> value.contains(keyword) } }) return candidate.variant
    }
    return rule.fallback
}

private fun hashed(derivation: AtlasDerivation, id: String): Triple<String, String, String> {
    supported(derivation.hash.algorithm, "fnv1a32", "character.derivation.hash.algorithm")
    supported(derivation.hash.encoding, "utf8", "character.derivation.hash.encoding")
    supported(derivation.hash.offsetUnit, "bit", "character.derivation.hash.offsetUnit")
    val hash = fnv1a32(id)
    return Triple(
        dimensionVariant(derivation, "hair", hash),
        dimensionVariant(derivation, "skin", hash),
        dimensionVariant(derivation, "body", hash)
    )
}

/**
 * Bot 的外观：发型、肤色与体型取 botId 哈希的位段；服装取 role 关键词；道具取 capabilities 关键词；
 * 主 Bot 一律走帧清单登记的专属造型（id 命中 state.mainBotIds）。
 */
fun botAppearance(atlas: Atlas, botId: String, role: String?, capabilities: List<String>, isMainBot: Boolean): PixelAppearance {
    val derivation = atlas.derivation
    supported(derivation.outfit.from, "role", "character.derivation.outfit.from")
    supported(derivation.outfit.match, "keyword-contains", "character.derivation.outfit.match")
    supported(derivation.prop.from, "capabilities", "character.derivation.prop.from")
    supported(derivation.prop.match, "keyword-contains", "character.derivation.prop.match")
    supported(derivation.mainBot.from, "state.mainBotIds", "character.derivation.mainBot.from")
    supported(derivation.mainBot.match, "id-equals", "character.derivation.mainBot.match")
    val outfit = if (isMainBot) derivation.mainBot.outfit else matchKeyword(derivation.outfit, "outfit", role?.let { listOf(it) } ?: emptyList())
    val prop = if (isMainBot) derivation.mainBot.prop else matchKeyword(derivation.prop, "prop", capabilities)
    val (hair, skin, body) = hashed(derivation, botId)
    return PixelAppearance(hair = hair, skin = skin, body = body, outfit = outfit ?: throw AtlasError("帧清单的 character.derivation.outfit.fallback 缺失"), prop = prop)
}

/**
 * Agent 小人的外观（model-agent-appearance）：发型、肤色与体型以 agentId 为输入派生，
 * 服装取 fallback，不持道具，不参与主 Bot 专属造型匹配。
 */
fun agentAppearance(atlas: Atlas, agentId: String): PixelAppearance {
    val (hair, skin, body) = hashed(atlas.derivation, agentId)
    return PixelAppearance(
        hair = hair,
        skin = skin,
        body = body,
        outfit = atlas.derivation.outfit.fallback ?: throw AtlasError("帧清单的 character.derivation.outfit.fallback 缺失"),
        prop = null
    )
}

/**
 * 玩家化身的外观（pixel-office-player-avatar）：发型、肤色与体型以本机种子字符串为哈希输入派生，
 * 服装与道具走帧清单登记的固定专属造型（main 服装、不持道具），不随团队数据变化。
 */
fun avatarAppearance(atlas: Atlas, seed: String): PixelAppearance {
    val derivation = atlas.derivation
    supported(derivation.avatar.seedFrom, "local.avatarSeed", "character.derivation.avatar.seedFrom")
    val (hair, skin, body) = hashed(derivation, seed)
    return PixelAppearance(hair = hair, skin = skin, body = body, outfit = derivation.avatar.outfit, prop = derivation.avatar.prop)
}

/** 小人服装主色对应的色阶名：bot.color 是色阶名，不在清单里（或缺失）时取 defaultMainColor。 */
fun mainColorRampName(ramps: AtlasRamps, colorName: String?): String =
    if (colorName != null && ramps.mainColorRamps.containsKey(colorName)) colorName else ramps.defaultMainColor

private val HEX_COLOR = Regex("^#[0-9a-fA-F]{6}$")

/** 帧清单 ramps 的色值解析：只在这里用，校验失败按图集错误处理（昼夜叠加用的通用 hexToRgba 在 PixelDaylight.kt）。 */
private fun rampHexToRgba(hex: String): Rgba {
    if (!HEX_COLOR.matches(hex)) throw AtlasError("帧清单 ramps 的色值 $hex 不是井号加六位十六进制")
    val value = hex.substring(1, 7).toLong(16)
    return Rgba(r = ((value shr 16) and 0xff).toInt(), g = ((value shr 8) and 0xff).toInt(), b = (value and 0xff).toInt(), a = 255)
}

/**
 * 按外观替换保留槽位后的调色板（pixel-clients-read-raw-only）：肤色换 skin.base 与 skin.shade，
 * 服装主色换 main.base、main.shade 与 main.light；替换的位置只取帧清单登记的 reservedSlots。
 * 返回新数组，帧清单的调色板不被改动。
 */
fun paletteFor(atlas: Atlas, appearance: PixelAppearance, colorName: String?): List<Rgba> {
    val colors = atlas.palette.map { it.rgba }.toMutableList()
    fun replace(slot: String, hex: String) {
        val index = atlas.ramps.reservedSlots[slot]
        if (index == null || index < 0 || index >= colors.size) {
            throw AtlasError("帧清单的 reservedSlots.$slot 超出调色板范围")
        }
        colors[index] = rampHexToRgba(hex)
    }
    atlas.ramps.skinRamps[appearance.skin]?.let { skin ->
        replace("skin.base", skin.base)
        replace("skin.shade", skin.shade)
    }
    atlas.ramps.mainColorRamps[mainColorRampName(atlas.ramps, colorName)]?.let { main ->
        replace("main.base", main.base)
        replace("main.shade", main.shade)
        replace("main.light", main.light)
    }
    return colors
}

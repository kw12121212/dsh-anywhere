package work.keepwriting.core

/**
 * 像素图集的直读（tech/pixel-assets 的 pixel-clients-read-raw-only）。
 *
 * 只读调色板索引的原始位图（每像素 1 字节）与帧清单 JSON，不解码 PNG。
 * 帧清单自带各端合成所需的全部算法参数：这里只读取它登记的取值，遇到实现没支持的取值一律报错，
 * 不退回硬编码的等价实现（pixel-manifest-rule-fields-consumed）。调用方读入文件后交给 parseAtlas，
 * 本模块不读文件系统。与 Electron src/main/scene/atlas.ts 的 parseAtlas 对齐；
 * 既有 [PixelFramesManifest.parse] 的解析保持不变，外观派生只走这里。
 */

/** 帧清单缺失、结构畸形、引用落空，或登记了实现没支持的取值时抛出。 */
class AtlasError(message: String) : RuntimeException(message)

data class Rgba(val r: Int, val g: Int, val b: Int, val a: Int)

/** 帧清单登记的一个图像条目：在画布上的位置与在原始位图里的起始下标。 */
data class AtlasImage(
    val id: String,
    val kind: String,
    val x: Int,
    val y: Int,
    val width: Int,
    val height: Int,
    val offset: Int,
    val anchor: PixelGridPoint
)

data class PaletteEntry(val index: Int, val name: String, val rgba: Rgba)

data class AtlasTile(val id: String, val name: String, val image: String)

data class StatusIcon(val id: String, val name: String, val state: String, val colorSlot: String, val image: String)

data class Badge(val id: String, val name: String, val colorSlot: String, val image: String)

/** 叠层槽位的显示条件：要求服装为某个变体，或要求确有道具（帧清单登记的原始对象）。 */
data class LayoutSlot(
    val slot: String,
    val part: String,
    val dx: Int,
    val dy: Int,
    val requires: Json.Value.Object?
)

data class CharacterFrame(
    val id: String,
    val anim: String,
    val dir: String,
    val index: Int,
    val layout: String,
    val flip: Boolean,
    val showProp: Boolean,
    val bob: Int,
    val resolvedDir: String
)

data class MainColorRamp(val base: String, val shade: String, val light: String)

data class SkinRamp(val base: String, val shade: String)

/** 保留槽位与色阶：外观替换调色板色时只按这里的登记进行。 */
class AtlasRamps(
    val mainColorRamps: Map<String, MainColorRamp>,
    val skinRamps: Map<String, SkinRamp>,
    val defaultMainColor: String,
    val reservedSlots: Map<String, Int>
)

data class KeywordRule(val keywords: List<String>, val variant: String)

/** 关键词匹配规则（outfit / prop 共有）：来源字段、匹配方式、规则顺序与兜底值。 */
class KeywordMatching(
    val from: String,
    val match: String,
    val rules: List<KeywordRule>,
    val fallback: String?
)

data class AtlasDimension(val offset: Int, val bits: Int, val reduce: String, val variants: List<String>)

data class AtlasHashRule(val algorithm: String, val encoding: String, val offsetUnit: String)

data class MainBotRule(val from: String, val match: String, val outfit: String, val prop: String?)

/** 玩家化身的固定专属造型（pixel-office-player-avatar）：发型/肤色/体型以本机种子派生，服装与道具取固定值。 */
data class AvatarRule(val seedFrom: String, val outfit: String, val prop: String?)

/** 外观派生规则（帧清单 character.derivation）。 */
class AtlasDerivation(
    val hash: AtlasHashRule,
    val dimensions: Map<String, AtlasDimension>,
    val outfit: KeywordMatching,
    val prop: KeywordMatching,
    val mainBot: MainBotRule,
    val avatar: AvatarRule,
    val stateAnims: Map<String, String>
)

/** 环境生物母版（pixel-office-ambient-actors）：一个物种的帧尺寸、站立基点与两帧图像的 id。 */
data class AmbientSprite(
    val id: String,
    val name: String,
    val width: Int,
    val height: Int,
    val anchor: PixelGridPoint,
    val frames: List<String>
)

/** 小人帧的尺寸与锚点。 */
data class CharacterFrameSize(val width: Int, val height: Int, val anchor: PixelGridPoint)

class Atlas(
    val canvasWidth: Int,
    val canvasHeight: Int,
    val palette: List<PaletteEntry>,
    val paletteByName: Map<String, PaletteEntry>,
    val images: Map<String, AtlasImage>,
    val tiles: List<AtlasTile>,
    /** 环境生物帧表（frames.json 的 ambient），按登记顺序。 */
    val ambient: List<AmbientSprite>,
    val statusIcons: List<StatusIcon>,
    val badges: List<Badge>,
    val characterFrame: CharacterFrameSize,
    /** 布局名到叠层槽位列表。 */
    val layouts: Map<String, List<LayoutSlot>>,
    val frames: List<CharacterFrame>,
    val ramps: AtlasRamps,
    val derivation: AtlasDerivation,
    /** 原始位图，每像素 1 字节的调色板下标，0 为透明。 */
    val bitmap: ByteArray
)

private fun fail(what: String): Nothing = throw AtlasError("帧清单的 $what 缺失或类型不符")

/** 取对象的一个键；键缺失时抛错。显式的 null 原样返回，由调用方决定是否允许。 */
private fun value(obj: Json.Value.Object, key: String, what: String): Json.Value? =
    if (obj.members.containsKey(key)) obj.members[key] else fail(what)

private fun child(obj: Json.Value.Object, key: String, what: String): Json.Value.Object =
    asObject(value(obj, key, what)) ?: fail(what)

private fun text(obj: Json.Value.Object, key: String, what: String): String =
    nonEmptyString(value(obj, key, what)) ?: fail(what)

private fun integer(obj: Json.Value.Object, key: String, what: String, min: Long = Long.MIN_VALUE): Int {
    val field = asInteger(value(obj, key, what))
    if (field == null || field < min) fail(what)
    return field.toInt()
}

private fun flag(obj: Json.Value.Object, key: String, what: String): Boolean =
    (value(obj, key, what) as? Json.Value.BoolValue)?.value ?: fail(what)

private fun arrayField(obj: Json.Value.Object, key: String, what: String): List<Json.Value> =
    asArray(value(obj, key, what)) ?: fail(what)

/** 逐项解析数组；序号进到报错位置里。 */
private inline fun <T> parseList(items: List<Json.Value>, what: String, parse: (item: Json.Value.Object, label: String) -> T): List<T> =
    items.mapIndexed { position, item ->
        val label = "$what[$position]"
        parse(asObject(item) ?: fail(label), label)
    }

private fun point(obj: Json.Value.Object, what: String): PixelGridPoint =
    PixelGridPoint(integer(obj, "x", "$what.x", 0), integer(obj, "y", "$what.y", 0))

private fun parseKeywordRules(items: List<Json.Value>, what: String): List<KeywordRule> =
    parseList(items, what) { rule, label ->
        val keywords = stringList(value(rule, "keywords", "$label.keywords"))
        if (keywords.isEmpty()) fail("$label.keywords")
        KeywordRule(keywords = keywords, variant = text(rule, "variant", "$label.variant"))
    }

/** 可以为 null 的字符串字段：缺失报错，显式 null 原样返回。 */
private fun optionalText(obj: Json.Value.Object, key: String, what: String): String? {
    val field = value(obj, key, what)
    if (field == null || field is Json.Value.NullValue) return null
    return nonEmptyString(field) ?: fail(what)
}

private fun parseDerivation(raw: Json.Value?): AtlasDerivation {
    val root = asObject(raw) ?: fail("character.derivation")
    val what = "character.derivation"
    val hash = child(root, "hash", "$what.hash")
    val dimensionsValue = child(root, "dimensions", "$what.dimensions")
    val dimensions = LinkedHashMap<String, AtlasDimension>()
    for (name in dimensionsValue.members.keys) {
        val dimension = child(dimensionsValue, name, "$what.dimensions.$name")
        val variants = stringList(value(dimension, "variants", "$what.dimensions.$name.variants"))
        if (variants.isEmpty()) fail("$what.dimensions.$name.variants")
        dimensions[name] = AtlasDimension(
            offset = integer(dimension, "offset", "$what.dimensions.$name.offset", 0),
            bits = integer(dimension, "bits", "$what.dimensions.$name.bits", 1),
            reduce = text(dimension, "reduce", "$what.dimensions.$name.reduce"),
            variants = variants
        )
    }
    val outfit = child(root, "outfit", "$what.outfit")
    val prop = child(root, "prop", "$what.prop")
    val mainBot = child(root, "mainBot", "$what.mainBot")
    val avatar = child(root, "avatar", "$what.avatar")
    val stateAnimsValue = child(root, "stateAnims", "$what.stateAnims")
    val stateAnims = LinkedHashMap<String, String>()
    for (status in stateAnimsValue.members.keys) {
        stateAnims[status] = text(stateAnimsValue, status, "$what.stateAnims.$status")
    }
    return AtlasDerivation(
        hash = AtlasHashRule(
            algorithm = text(hash, "algorithm", "$what.hash.algorithm"),
            encoding = text(hash, "encoding", "$what.hash.encoding"),
            offsetUnit = text(hash, "offsetUnit", "$what.hash.offsetUnit")
        ),
        dimensions = dimensions,
        outfit = KeywordMatching(
            from = text(outfit, "from", "$what.outfit.from"),
            match = text(outfit, "match", "$what.outfit.match"),
            rules = parseKeywordRules(arrayField(outfit, "rules", "$what.outfit.rules"), "$what.outfit.rules"),
            fallback = text(outfit, "fallback", "$what.outfit.fallback")
        ),
        prop = KeywordMatching(
            from = text(prop, "from", "$what.prop.from"),
            match = text(prop, "match", "$what.prop.match"),
            rules = parseKeywordRules(arrayField(prop, "rules", "$what.prop.rules"), "$what.prop.rules"),
            fallback = optionalText(prop, "fallback", "$what.prop.fallback")
        ),
        mainBot = MainBotRule(
            from = text(mainBot, "from", "$what.mainBot.from"),
            match = text(mainBot, "match", "$what.mainBot.match"),
            outfit = text(mainBot, "outfit", "$what.mainBot.outfit"),
            prop = optionalText(mainBot, "prop", "$what.mainBot.prop")
        ),
        avatar = AvatarRule(
            seedFrom = text(avatar, "seedFrom", "$what.avatar.seedFrom"),
            outfit = text(avatar, "outfit", "$what.avatar.outfit"),
            prop = optionalText(avatar, "prop", "$what.avatar.prop")
        ),
        stateAnims = stateAnims
    )
}

private fun parseRamps(raw: Json.Value?): AtlasRamps {
    val root = asObject(raw) ?: fail("ramps")
    val what = "ramps"
    val mainColorRampsValue = child(root, "mainColorRamps", "$what.mainColorRamps")
    val mainColorRamps = LinkedHashMap<String, MainColorRamp>()
    for (name in mainColorRampsValue.members.keys) {
        val ramp = child(mainColorRampsValue, name, "$what.mainColorRamps.$name")
        mainColorRamps[name] = MainColorRamp(
            base = text(ramp, "base", "$what.mainColorRamps.$name.base"),
            shade = text(ramp, "shade", "$what.mainColorRamps.$name.shade"),
            light = text(ramp, "light", "$what.mainColorRamps.$name.light")
        )
    }
    val skinRampsValue = child(root, "skinRamps", "$what.skinRamps")
    val skinRamps = LinkedHashMap<String, SkinRamp>()
    for (name in skinRampsValue.members.keys) {
        val skin = child(skinRampsValue, name, "$what.skinRamps.$name")
        skinRamps[name] = SkinRamp(
            base = text(skin, "base", "$what.skinRamps.$name.base"),
            shade = text(skin, "shade", "$what.skinRamps.$name.shade")
        )
    }
    val reservedSlotsValue = child(root, "reservedSlots", "$what.reservedSlots")
    val reservedSlots = LinkedHashMap<String, Int>()
    for (name in reservedSlotsValue.members.keys) {
        reservedSlots[name] = integer(reservedSlotsValue, name, "$what.reservedSlots.$name", 0)
    }
    return AtlasRamps(
        mainColorRamps = mainColorRamps,
        skinRamps = skinRamps,
        defaultMainColor = text(root, "defaultMainColor", "$what.defaultMainColor"),
        reservedSlots = reservedSlots
    )
}

/** 断言帧清单登记的取值是本实现支持的；清单换了取值而实现没跟上时是硬失败。 */
private fun supported(actual: String, expected: String, what: String) {
    if (actual != expected) throw AtlasError("帧清单的 $what 取值为 $actual，实现只支持 $expected")
}

private val PLACEHOLDER = Regex("""\{([a-z]+)\}""")

/**
 * 叠层槽位的 part 模板解析后必须直接命中图像条目（pixel-manifest-part-ids-resolvable）：
 * 占位符只能取帧清单登记的取值，每一种取值组合都必须存在对应的图像。
 */
private fun validateSlotParts(
    layouts: Map<String, List<LayoutSlot>>,
    images: Map<String, AtlasImage>,
    derivation: AtlasDerivation
) {
    val outfitVariants = derivation.outfit.rules.map { it.variant } + listOfNotNull(derivation.outfit.fallback, derivation.mainBot.outfit)
    val propVariants = derivation.prop.rules.map { it.variant } + listOfNotNull(derivation.mainBot.prop)
    val choices = mapOf(
        "dir" to layouts.keys.toList(),
        "hair" to (derivation.dimensions["hair"]?.variants ?: emptyList()),
        "body" to (derivation.dimensions["body"]?.variants ?: emptyList()),
        "outfit" to outfitVariants,
        "prop" to propVariants
    )
    for ((dir, slots) in layouts) {
        for (slot in slots) {
            val names = PLACEHOLDER.findAll(slot.part).map { it.groupValues[1] }.toList()
            var expanded = listOf(slot.part)
            for (name in names) {
                val options = choices[name]
                if (options == null || options.isEmpty()) {
                    throw AtlasError("叠层槽位 $dir.${slot.slot} 的占位符 {$name} 没有可取的登记值")
                }
                // 与 JS 的 String.replace(字符串) 一致：每个模板只替换首个同名占位符。
                expanded = expanded.flatMap { template -> options.map { option -> template.replaceFirst("{$name}", option) } }
            }
            for (part in expanded) {
                if (part !in images) throw AtlasError("布局 $dir 的槽位 ${slot.slot} 解析出帧清单没有登记的图像 $part")
            }
        }
    }
}

/**
 * 解析帧清单与原始位图。字节数必须等于画布宽乘高，图像条目必须落在位图范围内，
 * 状态图标、瓦片与叠层槽位引用的图像和色槽必须存在，算法取值必须是实现支持的，否则抛错。
 */
fun parseAtlas(frames: Json.Value?, atlasBin: ByteArray): Atlas {
    val root = asObject(frames) ?: fail("根对象")
    val canvas = child(root, "canvas", "canvas")
    val width = integer(canvas, "width", "canvas.width", 1)
    val height = integer(canvas, "height", "canvas.height", 1)
    if (atlasBin.size != width * height) {
        throw AtlasError("atlas.bin 有 ${atlasBin.size} 字节，画布 $width 乘 $height 应为 ${width * height} 字节")
    }

    val palette = ArrayList<PaletteEntry>()
    val paletteByName = LinkedHashMap<String, PaletteEntry>()
    parseList(arrayField(root, "palette", "palette"), "palette") { entry, label ->
        val name = text(entry, "name", "$label.name")
        val channels = arrayField(entry, "rgba", "$label.rgba").map { channel ->
            val wrapper = Json.Value.Object(mapOf("channel" to channel))
            integer(wrapper, "channel", "$label.rgba", 0)
        }
        val index = integer(entry, "index", "$label.index", 0)
        if (channels.size != 4) fail("$label.rgba")
        if (index != palette.size || paletteByName.containsKey(name)) fail("$label 的 index")
        PaletteEntry(index = index, name = name, rgba = Rgba(channels[0], channels[1], channels[2], channels[3]))
            .also { record ->
                palette.add(record)
                paletteByName[name] = record
            }
    }

    val imagesValue = child(root, "images", "images")
    val images = LinkedHashMap<String, AtlasImage>()
    for (id in imagesValue.members.keys) {
        val image = child(imagesValue, id, "images.$id")
        val record = AtlasImage(
            id = id,
            kind = text(image, "kind", "images.$id.kind"),
            x = integer(image, "x", "images.$id.x", 0),
            y = integer(image, "y", "images.$id.y", 0),
            width = integer(image, "width", "images.$id.width", 1),
            height = integer(image, "height", "images.$id.height", 1),
            offset = integer(image, "offset", "images.$id.offset", 0),
            anchor = point(child(image, "anchor", "images.$id.anchor"), "images.$id.anchor")
        )
        if (record.offset + record.width * record.height > atlasBin.size) {
            throw AtlasError("帧清单的图像 $id 超出原始位图范围")
        }
        images[id] = record
    }

    val tiles = parseList(arrayField(root, "tiles", "tiles"), "tiles") { tile, label ->
        AtlasTile(
            id = text(tile, "id", "$label.id"),
            name = text(tile, "name", "$label.name"),
            image = text(tile, "image", "$label.image")
        )
    }
    for (tile in tiles) {
        if (tile.image !in images) throw AtlasError("帧清单的瓦片 ${tile.id} 引用了没有登记的图像 ${tile.image}")
    }

    /** 带色槽的图像引用（状态图标与角标共有的四个字段）：图像与色槽都必须已登记。 */
    fun colored(item: Json.Value.Object, label: String, what: String): Badge {
        val record = Badge(
            id = text(item, "id", "$label.id"),
            name = text(item, "name", "$label.name"),
            colorSlot = text(item, "colorSlot", "$label.colorSlot"),
            image = text(item, "image", "$label.image")
        )
        if (record.image !in images) throw AtlasError("帧清单的${what} ${record.id} 引用了没有登记的图像 ${record.image}")
        if (!paletteByName.containsKey(record.colorSlot)) {
            throw AtlasError("帧清单的${what} ${record.id} 引用了没有登记的调色板色槽 ${record.colorSlot}")
        }
        return record
    }
    val statusIcons = parseList(arrayField(root, "statusIcons", "statusIcons"), "statusIcons") { item, label ->
        val badge = colored(item, label, "状态图标")
        StatusIcon(
            id = badge.id,
            name = badge.name,
            colorSlot = badge.colorSlot,
            image = badge.image,
            state = text(item, "state", "$label.state")
        )
    }
    val badges = parseList(arrayField(root, "badges", "badges"), "badges") { item, label -> colored(item, label, "角标") }
    val ambient = parseList(arrayField(root, "ambient", "ambient"), "ambient") { item, label ->
        val rawFrames = asArray(item.members["frames"])
            ?: throw AtlasError("帧清单的环境生物 $label 缺少 frames 数组")
        val frames = rawFrames.mapIndexed { index, frame ->
            val name = nonEmptyString(frame) ?: throw AtlasError("帧清单的环境生物 $label 第 $index 帧不是字符串")
            if (name !in images) throw AtlasError("帧清单的环境生物 $label 引用了没有登记的图像 $name")
            name
        }
        AmbientSprite(
            id = text(item, "id", "$label.id"),
            name = text(item, "name", "$label.name"),
            width = integer(item, "width", "$label.width", 1),
            height = integer(item, "height", "$label.height", 1),
            anchor = point(child(item, "anchor", "$label.anchor"), "$label.anchor"),
            frames = frames
        )
    }

    val character = child(root, "character", "character")
    val frame = child(character, "frame", "character.frame")
    val characterFrame = CharacterFrameSize(
        width = integer(frame, "width", "character.frame.width", 1),
        height = integer(frame, "height", "character.frame.height", 1),
        anchor = point(child(frame, "anchor", "character.frame.anchor"), "character.frame.anchor")
    )
    val layoutsValue = child(character, "layouts", "character.layouts")
    val layouts = LinkedHashMap<String, List<LayoutSlot>>()
    for (dir in layoutsValue.members.keys) {
        layouts[dir] = parseList(
            arrayField(layoutsValue, dir, "character.layouts.$dir"),
            "character.layouts.$dir"
        ) { slot, label ->
            // requires 可省略：没有显示条件的槽位一律叠放；显式的 null 同样当作没有条件。
            val requirement = if (slot.members.containsKey("requires")) slot.members["requires"].nonNil() else null
            if (requirement != null && asObject(requirement) == null) fail("$label.requires")
            LayoutSlot(
                slot = text(slot, "slot", "$label.slot"),
                part = text(slot, "part", "$label.part"),
                dx = integer(slot, "dx", "$label.dx", 0),
                dy = integer(slot, "dy", "$label.dy", 0),
                requires = requirement?.let { asObject(it) }
            )
        }
    }
    val characterFrames = parseList(
        arrayField(character, "frames", "character.frames"),
        "character.frames"
    ) { item, label ->
        CharacterFrame(
            id = text(item, "id", "$label.id"),
            anim = text(item, "anim", "$label.anim"),
            dir = text(item, "dir", "$label.dir"),
            index = integer(item, "index", "$label.index", 0),
            layout = text(item, "layout", "$label.layout"),
            flip = flag(item, "flip", "$label.flip"),
            showProp = flag(item, "showProp", "$label.showProp"),
            // 整体起伏可为负（上浮），所以不限下界；deltas 由渲染时按槽位读取，这里不解析。
            bob = integer(item, "bob", "$label.bob"),
            resolvedDir = text(item, "resolvedDir", "$label.resolvedDir")
        )
    }
    val frameIds = HashSet<String>()
    for (item in characterFrames) {
        if (!frameIds.add(item.id)) throw AtlasError("帧清单的姿态帧 id 重复：${item.id}")
        if (item.layout !in layouts) throw AtlasError("帧清单的姿态帧 ${item.id} 引用了没有登记的布局 ${item.layout}")
    }

    val derivation = parseDerivation(value(character, "derivation", "character.derivation"))
    supported(derivation.hash.algorithm, "fnv1a32", "character.derivation.hash.algorithm")
    supported(derivation.hash.encoding, "utf8", "character.derivation.hash.encoding")
    supported(derivation.hash.offsetUnit, "bit", "character.derivation.hash.offsetUnit")
    for ((name, dimension) in derivation.dimensions) supported(dimension.reduce, "modulo", "character.derivation.dimensions.$name.reduce")
    supported(derivation.outfit.from, "role", "character.derivation.outfit.from")
    supported(derivation.outfit.match, "keyword-contains", "character.derivation.outfit.match")
    supported(derivation.prop.from, "capabilities", "character.derivation.prop.from")
    supported(derivation.prop.match, "keyword-contains", "character.derivation.prop.match")
    supported(derivation.mainBot.from, "state.mainBotIds", "character.derivation.mainBot.from")
    supported(derivation.mainBot.match, "id-equals", "character.derivation.mainBot.match")
    // 玩家化身的固定专属造型：种子只认本机 avatarSeed；服装与道具只取登记过的变体（或不变道具）。
    supported(derivation.avatar.seedFrom, "local.avatarSeed", "character.derivation.avatar.seedFrom")
    val outfitVariants = derivation.outfit.rules.map { it.variant } + listOfNotNull(derivation.outfit.fallback, derivation.mainBot.outfit)
    if (derivation.avatar.outfit !in outfitVariants) {
        throw AtlasError("帧清单的 character.derivation.avatar.outfit 取值为 ${derivation.avatar.outfit}，不在登记的服装变体里")
    }
    val propVariants = derivation.prop.rules.map { it.variant } + listOfNotNull(derivation.mainBot.prop)
    if (derivation.avatar.prop != null && derivation.avatar.prop !in propVariants) {
        throw AtlasError(
            "帧清单的 character.derivation.avatar.prop 取值为 ${derivation.avatar.prop}，不是登记的道具变体也不是 null"
        )
    }
    val anims = characterFrames.map { it.anim }.toSet()
    for ((status, anim) in derivation.stateAnims) {
        if (anim !in anims) throw AtlasError("帧清单的 stateAnims 把 $status 映射到没有姿态帧的动作 $anim")
    }
    validateSlotParts(layouts, images, derivation)

    return Atlas(
        canvasWidth = width,
        canvasHeight = height,
        palette = palette,
        paletteByName = paletteByName,
        images = images,
        tiles = tiles,
        ambient = ambient,
        statusIcons = statusIcons,
        badges = badges,
        characterFrame = characterFrame,
        layouts = layouts,
        frames = characterFrames,
        ramps = parseRamps(value(root, "ramps", "ramps")),
        derivation = derivation,
        bitmap = atlasBin
    )
}

/** 某状态的状态图标；清单没有登记该状态时为 null。 */
fun statusIcon(atlas: Atlas, state: String): StatusIcon? = atlas.statusIcons.firstOrNull { it.state == state }

/** 状态到动作的映射（帧清单的 stateAnims）；清单没有登记该状态时为 null。 */
fun animForStatus(atlas: Atlas, status: String): String? = atlas.derivation.stateAnims[status]

// ---------- 取帧与像素读取（对齐 Electron atlas.ts 与 draw-floor.ts，供 app 渲染器使用） ----------

private val TRANSPARENT = Rgba(0, 0, 0, 0)

/** 读原始位图的一个调色板下标（图像条目内坐标，行距是整幅画布宽）；越界读作透明。 */
fun indexAt(atlas: Atlas, image: AtlasImage, col: Int, row: Int): Int {
    if (col < 0 || row < 0 || col >= image.width || row >= image.height) return 0
    val index = image.offset + row * atlas.canvasWidth + col
    val value = atlas.bitmap.getOrNull(index)?.toInt() ?: return 0
    return value and 0xFF
}

/** 按图像条目取出整幅调色板索引位图（宽乘高，按行排列）。 */
fun readImageIndices(atlas: Atlas, image: AtlasImage): ByteArray {
    val indices = ByteArray(image.width * image.height)
    for (row in 0 until image.height) {
        for (col in 0 until image.width) indices[row * image.width + col] = indexAt(atlas, image, col, row).toByte()
    }
    return indices
}

/** 按调色板解析一个下标的 rgba；下标超出调色板读作透明。 */
fun resolveRgba(atlas: Atlas, index: Int): Rgba = atlas.palette.getOrNull(index)?.rgba ?: TRANSPARENT

/** 某动作的全部姿态帧，按 index 升序。 */
fun framesOfAnim(atlas: Atlas, anim: String): List<CharacterFrame> = atlas.frames.filter { it.anim == anim }.sortedBy { it.index }

/** 某瓦片的图像条目；清单没有登记该瓦片时为 null。 */
fun tileImage(atlas: Atlas, tileId: String): AtlasImage? {
    val tile = atlas.tiles.firstOrNull { it.id == tileId } ?: return null
    return atlas.images[tile.image]
}

/**
 * 某动作在指定朝向可用的帧（electron-office-actor-interaction）：先取 dir 恰为该朝向的帧，
 * 没有再退回 resolvedDir（布局朝向）等于该朝向的帧——朝左只取左帧、朝右只取翻转的右帧，同一朝向不混入翻转帧。
 * 待机与工作动作只有朝下的帧：朝左、右、上时退回布局朝向也找不到，由调用方回退到朝下的待机首帧。
 */
fun framesForFacing(atlas: Atlas, anim: String, facing: String): List<CharacterFrame> {
    val frames = framesOfAnim(atlas, anim)
    val exact = frames.filter { it.dir == facing }
    return if (exact.isNotEmpty()) exact else frames.filter { it.resolvedDir == facing }
}

/** 取某动作在指定朝向的首帧（index 最小）：首帧形态不播放动画。 */
fun firstFrame(atlas: Atlas, anim: String, facing: String): CharacterFrame? = framesForFacing(atlas, anim, facing).firstOrNull()

/** 按动作、朝向与帧序号选帧（帧序号由 PixelAnimation.frameIndexFor 按动画相位与帧数取模得到）。 */
fun selectFrame(atlas: Atlas, anim: String, facing: String, index: Int): CharacterFrame? {
    val frames = framesForFacing(atlas, anim, facing)
    if (frames.isEmpty()) return null
    return frames[(kotlin.math.abs(index.toLong()) % frames.size).toInt()]
}

/** 某动作在指定朝向登记的帧数（帧清单）；没登记该朝向为 0。 */
fun frameCountOf(atlas: Atlas, anim: String, facing: String): Int = framesForFacing(atlas, anim, facing).size

/**
 * 解析叠层槽位的部件图像：占位符按帧清单 character.derivation 的登记取值——
 * {dir}=该帧的朝向（布局名）、{hair}/{body}/{outfit}/{prop}=外观（scene-core 的 botAppearance 产出）。
 * 需要道具而外观没有道具的槽位不画；要求服装为某个变体而外观不是时也不画。
 */
fun resolvePart(slot: LayoutSlot, facing: String, appearance: PixelAppearance): String? {
    val requires = slot.requires
    if (requires != null && asBoolean(requires.members["prop"]) == true && appearance.prop == null) return null
    val requiredOutfit = requires?.let { nonEmptyString(it.members["outfit"]) }
    if (requiredOutfit != null && requiredOutfit != appearance.outfit) return null
    val values = mapOf(
        "dir" to facing,
        "hair" to appearance.hair,
        "body" to appearance.body,
        "outfit" to appearance.outfit,
        "prop" to (appearance.prop ?: "")
    )
    val part = PLACEHOLDER.replace(slot.part) { match -> values[match.groupValues[1]] ?: "" }
    return if (part.isEmpty() || part.contains('{')) null else part
}

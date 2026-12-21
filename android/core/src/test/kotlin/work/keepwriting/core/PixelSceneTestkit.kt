package work.keepwriting.core

import java.io.File

/**
 * 测试专用的装载助手（只有 *.kt 测试引用；生产代码不引用）：从仓库根读入场景规格、像素图集与 golden 夹具。
 * 与 Electron src/main/scene/testkit.ts 对齐：夹具是 ok 与 value 信封，这里取 value。
 */
object PixelSceneTestkit {
    data class ManifestEntry(
        val id: String,
        val coversRules: List<String>,
        val files: Map<String, String>,
        val tick: Int
    )

    /** 期望快照：coversRules 与 result。 */
    data class Expected(val coversRules: List<String>, val result: Json.Value?)

    fun repoRoot(): File {
        var dir = File(System.getProperty("user.dir")).absoluteFile
        while (dir.parentFile != null) {
            if (File(dir, "testdata/pixel-office/scene-spec.json").exists()) return dir
            dir = dir.parentFile
        }
        error("无法定位仓库根目录 testdata/pixel-office/scene-spec.json")
    }

    fun readText(path: String): String = File(repoRoot(), path).readText(Charsets.UTF_8)

    fun readBytes(path: String): ByteArray = File(repoRoot(), path).readBytes()

    fun readJson(path: String): Json.Value? = Json.parse(readText(path))

    /** 夹具应答的 value 对象（去掉 ok 与 value 信封）。 */
    fun envelopeValue(path: String): Json.Value? = memberOf(readJson(path), "value")

    fun fixturePath(fixtureId: String, file: String): String =
        "testdata/pixel-office/fixtures/$fixtureId/$file.json"

    fun loadSceneSpec(): SceneSpec = parseSceneSpec(readText("testdata/pixel-office/scene-spec.json"))

    fun loadExpected(expectedId: String): Expected {
        return loadExpectedAt("testdata/pixel-office/expected/$expectedId.json")
    }

    /** 按完整路径读期望快照（门按字面路径核对快照引用）。 */
    fun loadExpectedAt(path: String): Expected {
        val root = asObject(readJson(path))
        return Expected(
            coversRules = stringList(root?.members?.get("coversRules")),
            result = root?.members?.get("result")
        )
    }

    /** 像素图集：frames.json 加原始位图 atlas.bin（与 Electron testkit 的 loadAtlas 同源）。 */
    fun loadAtlas(): Atlas = parseAtlas(
        readJson("assets/pixel/generated/frames.json"),
        readBytes("assets/pixel/generated/atlas.bin")
    )

    fun atlasBin(): ByteArray = readBytes("assets/pixel/generated/atlas.bin")

    // ---------- 场景级用例共用的基础输入（与 Electron states.test.ts 的 baseState / idleLive 同一份） ----------

    /** 一个 Bot b：没有 sectionId，是房间 r1 的成员；r2 的成员是名册外的 x。 */
    fun baseState(): Json.Value.Object = jsonObj(
        "sections" to listOf(jsonObj("id" to "s1", "name" to "一"), jsonObj("id" to "s2", "name" to "二")),
        "bots" to listOf(jsonObj("id" to "b", "sessionId" to "s-b", "parts" to listOf("p-1"), "name" to "B")),
        "rooms" to listOf(
            jsonObj("id" to "r1", "sectionId" to "s1", "members" to listOf("b")),
            jsonObj("id" to "r2", "sectionId" to "s2", "members" to listOf("x"))
        )
    )

    /** 空闲的 live：work 下各表都为空。 */
    fun idleLive(): Json.Value.Object = jsonObj(
        "work" to jsonObj("bots" to jsonObj(), "rooms" to jsonObj(), "delegations" to jsonObj(), "paused" to listOf<Any?>(), "approvals" to listOf<Any?>())
    )

    /** 改一份 JSON 副本（Json 值树不可变：转成可变 Kotlin 树改完再转回）。 */
    fun Json.Value.Object.changed(block: (MutableMap<String, Any?>) -> Unit): Json.Value.Object {
        @Suppress("UNCHECKED_CAST")
        val tree = toJsonAny(this) as MutableMap<String, Any?>
        block(tree)
        return json(tree) as Json.Value.Object
    }

    @Suppress("UNCHECKED_CAST")
    fun MutableMap<String, Any?>.bot(index: Int): MutableMap<String, Any?> =
        (this["bots"] as MutableList<MutableMap<String, Any?>>)[index]

    @Suppress("UNCHECKED_CAST")
    fun MutableMap<String, Any?>.room(index: Int): MutableMap<String, Any?> =
        (this["rooms"] as MutableList<MutableMap<String, Any?>>)[index]

    @Suppress("UNCHECKED_CAST")
    fun MutableMap<String, Any?>.work(): MutableMap<String, Any?> = this["work"] as MutableMap<String, Any?>

    /** 改一份帧清单副本再交给 parseAtlas，断言解析拒绝它（敏感性与快速失败用例）。 */
    fun framesWith(mutate: (MutableMap<String, Any?>) -> Unit): Json.Value.Object {
        @Suppress("UNCHECKED_CAST")
        val copy = toJsonAny(readJson("assets/pixel/generated/frames.json")) as MutableMap<String, Any?>
        mutate(copy)
        return json(copy) as Json.Value.Object
    }

    /** 夹具的来源清单条目；查不到直接抛错。 */
    fun manifestEntry(fixtureId: String): ManifestEntry {
        val root = asObject(readJson("testdata/pixel-office/fixtures-manifest.json"))
        val entry = asArray(root?.members?.get("fixtures"))
            ?.mapNotNull { asObject(it) }
            ?.firstOrNull { nonEmptyString(it.members["id"]) == fixtureId }
            ?: error("夹具来源清单里没有 $fixtureId")
        val files = LinkedHashMap<String, String>()
        asObject(entry.members["files"])?.members?.forEach { (key, value) ->
            nonEmptyString(value)?.let { files[key] = it }
        }
        return ManifestEntry(
            id = fixtureId,
            coversRules = stringList(entry.members["coversRules"]),
            files = files,
            tick = asInteger(entry.members["tick"])?.toInt() ?: 0
        )
    }

    // ---------- JSON 构造与规范化 ----------

    /** Kotlin 值转 JSON 值：null / Boolean / Int / Long / Double / String / List / Map（已是 Json.Value 的原样返回）。 */
    fun json(value: Any?): Json.Value? = when (value) {
        null -> null
        is Json.Value -> value
        is Boolean -> Json.Value.BoolValue(value)
        is Int -> Json.Value.NumberValue(value.toString())
        is Long -> Json.Value.NumberValue(value.toString())
        is Double -> Json.Value.NumberValue(value.toString())
        is String -> Json.Value.StringValue(value)
        is List<*> -> Json.Value.Array(value.map { json(it) ?: Json.Value.NullValue })
        is Map<*, *> -> {
            val members = LinkedHashMap<String, Json.Value>()
            for ((k, v) in value) members[k.toString()] = json(v) ?: Json.Value.NullValue
            Json.Value.Object(members)
        }
        else -> error("不支持的 JSON 值：${value::class}")
    }

    /** 对象构造（键按给出顺序）。 */
    fun jsonObj(vararg pairs: Pair<String, Any?>): Json.Value.Object {
        val members = LinkedHashMap<String, Json.Value>()
        for ((k, v) in pairs) members[k] = json(v) ?: Json.Value.NullValue
        return Json.Value.Object(members)
    }

    /** JSON 值转成可变的 Kotlin 树（对象为 LinkedHashMap、数组为 ArrayList、标量保留 Json.Value），便于改副本。 */
    fun toJsonAny(value: Json.Value?): Any? = when (value) {
        null -> null
        is Json.Value.Object -> {
            val out = LinkedHashMap<String, Any?>()
            for ((k, v) in value.members) out[k] = toJsonAny(v)
            out
        }
        is Json.Value.Array -> ArrayList<Any?>(value.items.map { toJsonAny(it) })
        else -> value
    }

    /**
     * 规范化（serialization-key-order、serialization-structural-compare）：对象键按码点字典序重排，
     * 数组保持顺序，数字统一成整数书写；与 Electron golden.test.ts 的 normalize 同义。
     */
    fun normalize(value: Json.Value?): Json.Value? = when (value) {
        null -> null
        is Json.Value.Array -> Json.Value.Array(value.items.map { normalize(it) ?: Json.Value.NullValue })
        is Json.Value.Object -> {
            val sorted = LinkedHashMap<String, Json.Value>()
            for (key in value.members.keys.sortedWith(CodepointOrder)) {
                sorted[key] = normalize(value.members[key]) ?: Json.Value.NullValue
            }
            Json.Value.Object(sorted)
        }
        is Json.Value.NumberValue -> Json.Value.NumberValue(canonicalNumber(value.raw))
        else -> value
    }

    private fun canonicalNumber(raw: String): String {
        val number = raw.toDoubleOrNull() ?: return raw
        if (number.isNaN() || number.isInfinite()) return raw
        if (number == Math.rint(number) && Math.abs(number) < 9.007199254740992E15) return number.toLong().toString()
        return raw
    }

    /** 规范化后的 JSON 文本，用于逐字节比较。 */
    fun canonicalJson(value: Json.Value?): String = Json.encode(normalize(value) ?: Json.Value.NullValue)

    /** 断言两份 JSON 规范化后逐项一致；不一致时给出第一处差异的上下文。 */
    fun assertNormalizedEquals(expected: Json.Value?, actual: Json.Value?, message: String? = null) {
        val left = canonicalJson(expected)
        val right = canonicalJson(actual)
        if (left == right) return
        var index = 0
        while (index < left.length && index < right.length && left[index] == right[index]) index++
        val from = (index - 80).coerceAtLeast(0)
        val windowLeft = left.substring(from).take(200)
        val windowRight = right.substring(from).take(200)
        val context = if (index >= left.length) "<结束>" else windowLeft
        val contextRight = if (index >= right.length) "<结束>" else windowRight
        throw AssertionError(
            "规范化后不一致（首处差异在第 $index 个字符）${message?.let { "：$it" } ?: ""}\n" +
                "期望：…$context\n实际：…$contextRight"
        )
    }

    /** 断言两份 JSON 规范化后不一致（敏感性用例）。 */
    fun assertNormalizedNotEquals(expected: Json.Value?, actual: Json.Value?, message: String? = null) {
        val left = canonicalJson(expected)
        val right = canonicalJson(actual)
        if (left == right) throw AssertionError("规范化后仍然相等${message?.let { "：$it" } ?: ""}")
    }

    // ---------- 规格副本 ----------

    private class SpecCopy(val tree: MutableMap<String, Any?>)

    private fun copy(): SpecCopy {
        @Suppress("UNCHECKED_CAST")
        val tree = toJsonAny(readJson("testdata/pixel-office/scene-spec.json")) as MutableMap<String, Any?>
        return SpecCopy(tree)
    }

    private fun partitionsOf(copy: SpecCopy): MutableMap<String, Any?> {
        @Suppress("UNCHECKED_CAST")
        return copy.tree["partitions"] as MutableMap<String, Any?>
    }

    private fun rulesOf(copy: SpecCopy, partition: String): MutableList<Any?> {
        @Suppress("UNCHECKED_CAST")
        val body = partitionsOf(copy)[partition] as MutableMap<String, Any?>
        return body["rules"] as MutableList<Any?>
    }

    private fun ruleOf(copy: SpecCopy, partition: String, id: String): MutableMap<String, Any?> {
        val rule = rulesOf(copy, partition).firstOrNull { item ->
            @Suppress("UNCHECKED_CAST")
            nonEmptyString((item as? Map<String, Any?>)?.get("id") as? Json.Value) == id
        } ?: error("规格副本里没有 $partition/$id")
        @Suppress("UNCHECKED_CAST")
        return rule as MutableMap<String, Any?>
    }

    private fun encode(copy: SpecCopy): String = Json.encode(json(copy.tree) ?: Json.Value.NullValue)

    /** 改一份规格副本里的一个参数，再按副本重新解析；用来证明结果确实读自规格。 */
    fun specWithParam(partition: String, ruleId: String, param: String, value: Any?): SceneSpec {
        val copy = copy()
        @Suppress("UNCHECKED_CAST")
        val params = ruleOf(copy, partition, ruleId)["params"] as MutableMap<String, Any?>
        params[param] = value
        return parseSceneSpec(encode(copy))
    }

    fun specWithoutPartition(partition: String): String {
        val copy = copy()
        partitionsOf(copy).remove(partition)
        return encode(copy)
    }

    fun specWithRuleId(partition: String, ruleId: String, newId: String?): String {
        val copy = copy()
        val rule = ruleOf(copy, partition, ruleId)
        if (newId == null) rule.remove("id") else rule["id"] = newId
        return encode(copy)
    }

    fun specWithoutRules(partition: String): String {
        val copy = copy()
        @Suppress("UNCHECKED_CAST")
        (partitionsOf(copy)[partition] as MutableMap<String, Any?>).remove("rules")
        return encode(copy)
    }

    fun specWithParamValue(partition: String, ruleId: String, param: String, value: Any?): String {
        val copy = copy()
        @Suppress("UNCHECKED_CAST")
        val params = ruleOf(copy, partition, ruleId)["params"] as MutableMap<String, Any?>
        params[param] = value
        return encode(copy)
    }
}

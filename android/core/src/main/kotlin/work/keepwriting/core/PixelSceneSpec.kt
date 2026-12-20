package work.keepwriting.core

/**
 * 场景规格的读取与取参（tech/pixel-scene 的 scene-spec-single-source）。
 *
 * 场景逻辑的唯一真相源是 testdata/pixel-office/scene-spec.json：实现只读其中的规则 id 与参数，
 * 不把规格参数硬编码成实现内的常量。文件由调用方读入后交给 parseSceneSpec，本模块不读文件系统。
 * 与 Electron src/main/scene/spec.ts、json.ts 逐段对齐；纯 JVM，零 android.*、零 javax.imageio。
 */

/** 场景规格的十一个分区。 */
val SCENE_SPEC_PARTITION_NAMES: List<String> = listOf(
    "ambient",
    "conflict",
    "degrade",
    "interaction",
    "layout",
    "model",
    "pathfinding",
    "scale",
    "serialization",
    "states",
    "visiting"
)

/** 规格里的一条规则：id、说明与参数（参数值只含整数与字符串常量）。 */
data class SceneRule(
    val id: String,
    val statement: String,
    val params: Json.Value.Object
)

/** 规格缺失、结构畸形或参数取值与实现不符时抛出。 */
class SceneSpecError(message: String) : RuntimeException(message)

/**
 * 解析后的场景规格。畸形 JSON 值在 Kotlin 里统一表示为 [Json.Value]（JSON null 与字段缺失都记作 Kotlin null），
 * 类型不符一律按缺失处理。
 */
class SceneSpec internal constructor(
    /** 十一个分区各自的规则，保持规格文件里的顺序。 */
    val partitions: Map<String, List<SceneRule>>,
    private val lookup: Map<String, SceneRule>
) {
    private fun partitionOf(partition: String): List<SceneRule> =
        partitions[partition] ?: throw SceneSpecError("场景规格缺少分区 $partition")

    /** 取一条规则；分区或规则不存在时抛错。 */
    fun rule(partition: String, id: String): SceneRule {
        partitionOf(partition)
        return lookup["$partition/$id"]
            ?: throw SceneSpecError("场景规格分区 $partition 缺少规则 $id")
    }

    /** 取字符串参数。 */
    fun string(partition: String, id: String, param: String): String {
        val value = nonEmptyString(rule(partition, id).params.members[param])
        if (value == null) throw SceneSpecError("场景规格规则 $id 的参数 $param 缺失或不是非空字符串")
        return value
    }

    /** 取整数参数。 */
    fun int(partition: String, id: String, param: String): Int {
        val value = asInteger(rule(partition, id).params.members[param])
        if (value == null) throw SceneSpecError("场景规格规则 $id 的参数 $param 缺失或不是整数")
        return value.toInt()
    }

    /** 取列表参数：逗号分隔的字符串或字符串数组，去掉空白项。 */
    fun list(partition: String, id: String, param: String): List<String> {
        val value = rule(partition, id).params.members[param]
        if (value is Json.Value.StringValue) {
            return value.value.split(',').map { it.trim() }.filter { it.isNotEmpty() }
        }
        if (value is Json.Value.Array) {
            return value.items.filterIsInstance<Json.Value.StringValue>()
                .map { it.value.trim() }
                .filter { it.isNotEmpty() }
        }
        throw SceneSpecError("场景规格规则 $id 的参数 $param 缺失或不是字符串与字符串数组")
    }

    /** 断言字符串参数等于实现支持的取值，不等则抛错：规格把取值改成实现没跟上是硬失败，不静默降级。 */
    fun assertSupported(partition: String, id: String, param: String, expected: String) {
        val actual = string(partition, id, param)
        if (actual != expected) {
            throw SceneSpecError("场景规格规则 $id 的参数 $param 取值为 $actual，实现只支持 $expected")
        }
    }
}

/**
 * 码点字典序比较（serialization-codepoint-order）：按 Unicode 码点逐字符比较，等价于 UTF-8 字节序；
 * 不使用区域敏感比较或规范等价比较。Kotlin 字符串按 UTF-16 存储，代理对会让码元序偏离码点序，
 * 所以逐码点迭代而不是直接比较码元。
 */
fun codepointCompare(a: String, b: String): Int {
    var i = 0
    var j = 0
    while (i < a.length && j < b.length) {
        val left = Character.codePointAt(a, i)
        val right = Character.codePointAt(b, j)
        if (left != right) return left - right
        i += Character.charCount(left)
        j += Character.charCount(right)
    }
    return when {
        i >= a.length && j >= b.length -> 0
        i >= a.length -> -1
        else -> 1
    }
}

/** 码点字典序比较器；sortedWith 为稳定排序。 */
val CodepointOrder: Comparator<String> = Comparator(::codepointCompare)

/** 去掉空字符串、去重后按码点字典序升序。 */
fun sortedDistinct(values: Iterable<String>): List<String> {
    val seen = LinkedHashSet<String>()
    for (value in values) {
        if (value.isNotEmpty()) seen.add(value)
    }
    return seen.sortedWith(CodepointOrder)
}

/** 按码点字典序升序的副本。 */
fun byCodepoint(values: List<String>): List<String> = values.sortedWith(CodepointOrder)

/** 值是普通对象时返回它，否则返回 null。数组不算对象。 */
fun asObject(value: Json.Value?): Json.Value.Object? = value as? Json.Value.Object

/** 值是数组时返回它，否则返回 null。 */
fun asArray(value: Json.Value?): List<Json.Value>? = (value as? Json.Value.Array)?.items

/** 值是非空字符串时返回它，空白字符串也算缺失。 */
fun nonEmptyString(value: Json.Value?): String? =
    (value as? Json.Value.StringValue)?.value?.takeIf { it.isNotBlank() }

/** 取数组里的全部字符串元素（空字符串除外）；不是数组时返回空数组。 */
fun stringList(value: Json.Value?): List<String> =
    asArray(value)?.filterIsInstance<Json.Value.StringValue>()?.map { it.value }?.filter { it.isNotEmpty() }
        ?: emptyList()

/** 值是布尔时返回它，否则返回 null。 */
fun asBoolean(value: Json.Value?): Boolean? = (value as? Json.Value.BoolValue)?.value

/**
 * 值是整数时返回它；小数、NaN、字符串数字都按缺失处理。
 * 用 Long 承接：委派的 startedAt 可能是毫秒时间戳，超出 Int 范围。
 */
fun asInteger(value: Json.Value?): Long? {
    val raw = (value as? Json.Value.NumberValue)?.raw ?: return null
    val number = raw.toDoubleOrNull() ?: return null
    if (number.isNaN() || number.isInfinite() || number != Math.rint(number)) return null
    return number.toLong()
}

/** 取对象某个键的值；不是对象时为 null。 */
fun memberOf(obj: Json.Value?, key: String): Json.Value? = (obj as? Json.Value.Object)?.members?.get(key)

/** JSON null 与字段缺失同义：都按 Kotlin null 处理（JS 的 null / undefined 被 `??` 一并当作缺失）。 */
fun Json.Value?.nonNil(): Json.Value? = if (this is Json.Value.NullValue) null else this

// ---------- 场景编码用的 JSON 构造（键按给出顺序书写，调用方保证码点升序） ----------

/** JSON 对象：键按给出顺序；Kotlin null 写成 JSON null。 */
internal fun jsonObject(vararg pairs: Pair<String, Json.Value?>): Json.Value.Object {
    val members = LinkedHashMap<String, Json.Value>()
    for ((key, value) in pairs) members[key] = value ?: Json.Value.NullValue
    return Json.Value.Object(members)
}

internal fun jsonInt(value: Int): Json.Value = Json.Value.NumberValue(value.toString())

internal fun jsonLong(value: Long): Json.Value = Json.Value.NumberValue(value.toString())

internal fun jsonString(value: String): Json.Value = Json.Value.StringValue(value)

internal fun jsonBool(value: Boolean): Json.Value = Json.Value.BoolValue(value)

/** 解析场景规格 JSON 文本：十一个分区必须齐备，每条规则必须带非空字符串 id。 */
fun parseSceneSpec(raw: String): SceneSpec {
    val parsed = Json.parse(raw) ?: throw SceneSpecError("场景规格不是合法 JSON：解析失败")
    val root = asObject(parsed)
    val partitionsValue = root?.let { asObject(it.members["partitions"]) }
    if (partitionsValue == null) throw SceneSpecError("场景规格缺少 partitions 对象")

    val partitions = LinkedHashMap<String, List<SceneRule>>()
    for ((name, rawBody) in partitionsValue.members) {
        val body = asObject(rawBody)
        val rulesValue = body?.let { asArray(it.members["rules"]) }
        if (rulesValue == null) throw SceneSpecError("场景规格分区 $name 缺少 rules 数组")
        val rules = ArrayList<SceneRule>()
        val ids = HashSet<String>()
        for (item in rulesValue) {
            val rule = asObject(item)
            val id = rule?.let { nonEmptyString(it.members["id"]) }
            if (rule == null || id == null) {
                throw SceneSpecError("场景规格分区 $name 里有规则缺 id 或 id 不是非空字符串")
            }
            if (!ids.add(id)) throw SceneSpecError("场景规格分区 $name 里规则 id 重复：$id")
            val statement = nonEmptyString(rule.members["statement"])
            val params = asObject(rule.members["params"]) ?: Json.Value.Object(emptyMap())
            rules.add(SceneRule(id = id, statement = statement ?: "", params = params))
        }
        partitions[name] = rules
    }
    for (name in SCENE_SPEC_PARTITION_NAMES) {
        if (partitions[name] == null) throw SceneSpecError("场景规格缺少分区 $name")
    }

    val lookup = HashMap<String, SceneRule>()
    for ((name, rules) in partitions) {
        for (rule in rules) lookup["$name/${rule.id}"] = rule
    }
    return SceneSpec(partitions, lookup)
}

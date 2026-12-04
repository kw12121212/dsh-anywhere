package work.keepwriting.core

/**
 * 外部 API（dsbot043-api-access）：
 * 解码 state 顶层 live.api 视图（与 api-set / api-token-revoke 返回的同形视图，apiView()），
 * 派生状态说明与目标摘要、校验端口与名称、判定 scope 风险、解码 api-audit 分页应答，
 * 并构造手机端允许的 api-* 请求体（开关、端口、低风险新建、吊销、审计读取）；
 * api-token-create 应答中的一次性明文令牌与视图分离，令牌类型的 toString 脱敏。
 * 复刻 DS-Bot 0.4.3 src/host/api/index.js（apiView/apiEndpoint）与 api/auth.js
 * （publicTokenMeta/readAudit/normalizeConfig/HIGH_RISK_SCOPES）及 client.js src/client/api-page.js
 * （OFF/statusHint/targetSummary/SCOPE_ITEMS）（tech/dsbot-api 的 api-access-endpoints-043）。
 * 所有解码对缺失与类型不符容错，不抛异常。
 */
object ApiAccess {
    /** api/auth.js DEFAULT_PORT。 */
    const val DEFAULT_PORT = 17830L

    /** api-set 端口契约：0–65535 的整数（0 表示由系统随机分配，与网页端一致）。 */
    const val PORT_MAX = 65535

    /** 令牌名称上限（api/auth.js：trim 后 slice(0, 80)）。 */
    const val NAME_MAX = 80

    /** 令牌前缀（api/auth.js：dsb_live_ + keyId + _ + secret）。 */
    const val TOKEN_PREFIX = "dsb_live_"

    /** 高风险 scope（api/auth.js HIGH_RISK_SCOPES）：手机端不提供（里程碑 intake api-token-on-phone）。 */
    val HIGH_RISK_SCOPES = setOf("approval", "team:manage")

    /** 手机端新建令牌可勾选的低风险 scope（顺序对齐 client.js SCOPE_ITEMS）。 */
    val LOW_RISK_SCOPES = listOf("read", "message", "event:ingest", "memory:write")

    /** 新建表单缺省 scope（api/auth.js DEFAULT_SCOPES）。 */
    val DEFAULT_SCOPES = listOf("read", "message")

    data class TokenMeta(
        val keyId: String,
        val name: String,
        val prefix: String,
        val scopes: List<String>,
        val targetScope: String,
        val botIds: List<String>,
        val roomIds: List<String>,
        val privateBotIds: List<String>,
        val createdAt: Long?,
        val expiresAt: Long?,
        val lastUsedAt: Long?,
        val paused: Boolean,
        val revoked: Boolean,
        val maxConcurrentRuns: Long?,
        val rateLimitPerMin: Long?,
    )

    data class View(
        val enabled: Boolean,
        val host: String,
        val port: Long,
        val boundPort: Long?,
        val openaiCompat: Boolean,
        val lanExposed: Boolean,
        /** 服务端 status：readonly | running | error | off。 */
        val status: String,
        /** 只读原因（status=readonly 时附带）。 */
        val readOnly: String?,
        val error: String?,
        val baseUrl: String?,
        val mcpUrl: String?,
        val openaiUrl: String?,
        val scopes: List<String>,
        val tokens: List<TokenMeta>,
    ) {
        val running: Boolean get() = status == "running"
    }

    /** 状态说明（client.js statusHint：readonly > error > running+baseUrl > off）。 */
    sealed interface Status {
        data class Readonly(val reason: String?) : Status
        data class Error(val message: String) : Status
        data class Running(val baseUrl: String?) : Status
        data object Off : Status
    }

    /** 一次性明文令牌：只在内存中保存，toString 不输出明文（防止日志、异常与诊断意外打印）。 */
    class SecretToken(val value: String) {
        override fun toString(): String = "SecretToken(***)"
        override fun equals(other: Any?): Boolean = other is SecretToken && other.value == value
        override fun hashCode(): Int = value.hashCode()
    }

    /** api-token-create 的应答：新视图、令牌元数据与一次性明文令牌（缺失时为 null）。 */
    data class Created(val view: View, val meta: TokenMeta?, val token: SecretToken?)

    /** 审计条目（auth.js recordAudit：只记元数据，绝无令牌明文与消息文本）。 */
    data class AuditEntry(
        val time: Long,
        val tokenId: String?,
        val tokenName: String?,
        val method: String,
        val path: String,
        val action: String?,
        val targetName: String?,
        val status: Long,
        val durationMs: Long,
    ) {
        val statusError: Boolean get() = status >= 400
    }

    /** api-audit 应答：新到旧条目与总数。 */
    data class Audit(val entries: List<AuditEntry>, val total: Long) {
        /** 还有更早条目可加载（offset 语义：从最新往回跳过的条数）。 */
        fun hasMore(loaded: Int): Boolean = loaded < total
    }

    private fun Json.Value.Object.str(k: String): String? = (members[k] as? Json.Value.StringValue)?.value
    private fun Json.Value.Object.bool(k: String): Boolean? = (members[k] as? Json.Value.BoolValue)?.value
    private fun Json.Value.Object.long(k: String): Long? =
        (members[k] as? Json.Value.NumberValue)?.raw?.let { it.toLongOrNull() ?: it.toDoubleOrNull()?.takeIf { n -> n.isFinite() }?.toLong() }
    private fun Json.Value.Object.ids(k: String): List<String> =
        ((members[k] as? Json.Value.Array)?.items ?: emptyList())
            .mapNotNull { (it as? Json.Value.StringValue)?.value?.takeIf { s -> s.isNotEmpty() } }
            .distinct()

    /** 远端 state 是否含外部 API 视图（团队页入口门控，设计决策 api-presence-gating；0.4.3 取代 mcp）。 */
    fun has(state: Json.Value.Object?): Boolean = state?.members?.get("api") is Json.Value.Object

    /** 从 state 解码 api；不含该字段返回 null。 */
    fun view(state: Json.Value.Object?): View? = (state?.members?.get("api") as? Json.Value.Object)?.let(::decode)

    /** 解码 api 视图；缺失字段按 api/auth.js 常量与 client.js OFF 的缺省值。 */
    fun decode(raw: Json.Value.Object): View {
        val tokens = ((raw.members["tokens"] as? Json.Value.Array)?.items ?: emptyList()).mapNotNull { v ->
            val o = v as? Json.Value.Object ?: return@mapNotNull null
            val keyId = o.str("keyId")?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            TokenMeta(
                keyId = keyId,
                name = o.str("name")?.takeIf { it.isNotBlank() } ?: keyId,
                prefix = o.str("prefix")?.takeIf { it.isNotBlank() } ?: "$TOKEN_PREFIX$keyId",
                scopes = o.strings("scopes"),
                targetScope = if (o.str("targetScope") == "all_public") "all_public" else "selected",
                botIds = o.ids("botIds"),
                roomIds = o.ids("roomIds"),
                privateBotIds = o.ids("privateBotIds"),
                createdAt = o.long("createdAt"),
                expiresAt = o.long("expiresAt"),
                lastUsedAt = o.long("lastUsedAt"),
                paused = o.bool("paused") == true,
                revoked = o.bool("revoked") == true,
                maxConcurrentRuns = o.long("maxConcurrentRuns"),
                rateLimitPerMin = o.long("rateLimitPerMin"),
            )
        }
        return View(
            enabled = raw.bool("enabled") == true,
            host = raw.str("host")?.takeIf { it.isNotBlank() } ?: "127.0.0.1",
            port = raw.long("port")?.takeIf { it in 0..PORT_MAX.toLong() } ?: DEFAULT_PORT,
            boundPort = raw.long("boundPort"),
            openaiCompat = raw.bool("openaiCompat") == true,
            lanExposed = raw.bool("lanExposed") == true,
            status = raw.str("status")?.takeIf { it in setOf("readonly", "running", "error", "off") } ?: "off",
            readOnly = raw.str("readOnly")?.takeIf { it.isNotBlank() },
            error = raw.str("error")?.takeIf { it.isNotBlank() },
            baseUrl = raw.str("baseUrl")?.takeIf { it.isNotBlank() },
            mcpUrl = raw.str("mcpUrl")?.takeIf { it.isNotBlank() },
            openaiUrl = raw.str("openaiUrl")?.takeIf { it.isNotBlank() },
            scopes = raw.strings("scopes"),
            tokens = tokens,
        )
    }

    private fun Json.Value.Object.strings(k: String): List<String> =
        ((members[k] as? Json.Value.Array)?.items ?: emptyList())
            .mapNotNull { (it as? Json.Value.StringValue)?.value?.takeIf { s -> s.isNotEmpty() } }
            .distinct()

    /** 写端点返回值若为 api 视图（api-set）或 {view: apiView} 包装（api-token-revoke/update）则解码，否则 null。 */
    fun decodeValue(value: Json.Value?): View? {
        val o = value as? Json.Value.Object ?: return null
        if (o.members.containsKey("status") && o.members.containsKey("tokens")) return decode(o)
        val inner = o.members["view"] as? Json.Value.Object ?: return null
        return inner.takeIf { it.members.containsKey("status") && it.members.containsKey("tokens") }?.let(::decode)
    }

    /** api-token-create 应答：视图 + 元数据 + 一次性明文令牌（只接受 dsb_live_ 前缀的字符串）。 */
    fun decodeCreated(value: Json.Value?): Created? {
        val o = value as? Json.Value.Object ?: return null
        val view = decodeValue(o.members["view"]) ?: return null
        val meta = (o.members["meta"] as? Json.Value.Object)?.let(::decodeMeta)
        val token = (o.members["token"] as? Json.Value.StringValue)?.value
            ?.takeIf { it.startsWith(TOKEN_PREFIX) && it.length > TOKEN_PREFIX.length }
        return Created(view, meta, token?.let(::SecretToken))
    }

    private fun decodeMeta(o: Json.Value.Object): TokenMeta? =
        o.str("keyId")?.takeIf { it.isNotBlank() }?.let { keyId ->
            TokenMeta(
                keyId = keyId,
                name = o.str("name")?.takeIf { it.isNotBlank() } ?: keyId,
                prefix = o.str("prefix")?.takeIf { it.isNotBlank() } ?: "$TOKEN_PREFIX$keyId",
                scopes = o.strings("scopes"),
                targetScope = if (o.str("targetScope") == "all_public") "all_public" else "selected",
                botIds = o.ids("botIds"),
                roomIds = o.ids("roomIds"),
                privateBotIds = o.ids("privateBotIds"),
                createdAt = o.long("createdAt"),
                expiresAt = o.long("expiresAt"),
                lastUsedAt = o.long("lastUsedAt"),
                paused = o.bool("paused") == true,
                revoked = o.bool("revoked") == true,
                maxConcurrentRuns = o.long("maxConcurrentRuns"),
                rateLimitPerMin = o.long("rateLimitPerMin"),
            )
        }

    /** api-audit 应答解码：{entries[新到旧], total}；缺少 entries 数组或形态不符返回 null。 */
    fun decodeAudit(value: Json.Value?): Audit? {
        val o = value as? Json.Value.Object ?: return null
        val arr = o.members["entries"] as? Json.Value.Array ?: return null
        val entries = arr.items.mapNotNull { v ->
            val e = v as? Json.Value.Object ?: return@mapNotNull null
            val method = e.str("method") ?: return@mapNotNull null
            AuditEntry(
                time = e.long("time") ?: 0L,
                tokenId = e.str("tokenId"),
                tokenName = e.str("tokenName")?.takeIf { it.isNotBlank() },
                method = method,
                path = e.str("path") ?: "",
                action = e.str("action"),
                targetName = e.str("targetName")?.takeIf { it.isNotBlank() },
                status = e.long("status") ?: 0L,
                durationMs = e.long("durationMs") ?: 0L,
            )
        }
        return Audit(entries = entries, total = o.long("total") ?: entries.size.toLong())
    }

    fun status(view: View): Status = when (view.status) {
        "readonly" -> Status.Readonly(view.readOnly)
        "error" -> Status.Error(view.error ?: "")
        "running" -> Status.Running(view.baseUrl)
        else -> Status.Off
    }

    /** 端口输入校验：0–65535 的整数（api-set 契约，0 表示随机端口）；不合法返回 null。 */
    fun parsePort(input: String): Long? {
        val t = input.trim()
        if (t.isEmpty() || t.length > 5 || !t.all { it in '0'..'9' }) return null
        return t.toLongOrNull()?.takeIf { it in 0..PORT_MAX }
    }

    /** 端口可保存：合法且与当前端口不同（client.js：未改动时 Save 禁用）。 */
    fun canSavePort(input: String, view: View): Boolean = parsePort(input)?.let { it != view.port } == true

    /**
     * 令牌名称规整：去首尾空白、截断到 80 个 UTF-16 单元（与服务端 slice(0, 80) 同一计量，服务端不会再截），
     * 截断处落在代理对中间时少取一个单元，不产生半个字符；空返回 null。
     */
    fun normalizeName(input: String): String? {
        val t = input.trim()
        if (t.isEmpty()) return null
        if (t.length <= NAME_MAX) return t
        val end = if (Character.isHighSurrogate(t[NAME_MAX - 1])) NAME_MAX - 1 else NAME_MAX
        return t.substring(0, end).trim().takeIf { it.isNotEmpty() }
    }

    /** scope 是否高风险（手机端不提供勾选，里程碑 intake api-token-on-phone）。 */
    fun isHighRisk(scope: String): Boolean = scope in HIGH_RISK_SCOPES

    /** 令牌目标摘要（client.js targetSummary：全部公开 / N Bots · N groups · N private / 无目标）。 */
    fun targetSummary(token: TokenMeta): String {
        val parts = mutableListOf<String>()
        if (token.targetScope == "all_public") {
            parts.add(I18n.tr("全部公开", "All public"))
        } else {
            val bots = token.botIds.size
            val rooms = token.roomIds.size
            if (bots > 0) parts.add(I18n.tr("$bots 个 Bot", "$bots Bot" + if (bots > 1) "s" else ""))
            if (rooms > 0) parts.add(I18n.tr("$rooms 个群", "$rooms group" + if (rooms > 1) "s" else ""))
            if (bots == 0 && rooms == 0 && token.privateBotIds.isEmpty()) parts.add(I18n.tr("无目标", "No targets"))
        }
        if (token.privateBotIds.isNotEmpty()) {
            val n = token.privateBotIds.size
            parts.add(I18n.tr("$n 个私有", "$n private"))
        }
        return parts.joinToString(" · ")
    }

    /** 令牌行的次要说明：目标摘要 · scope 列表（与网页端 token 行 hint 同构）。 */
    fun tokenHint(token: TokenMeta): String = targetSummary(token) + " · " + token.scopes.joinToString(", ")

    /** 审计条目主行（client.js：method path → targetName）。 */
    fun auditLine(entry: AuditEntry): String =
        entry.method + " " + entry.path + (entry.targetName?.let { " → $it" } ?: "")

    /** 审计条目次要行：令牌名（无则未认证） · 耗时。 */
    fun auditHint(entry: AuditEntry): String =
        (entry.tokenName ?: I18n.tr("未认证", "Unauthenticated")) + " · " + entry.durationMs + "ms"

    /** 请求体（DS-Bot 0.4.3 api/index.js apiEndpoint 契约；api-set 只发改动键）。 */
    object Requests {
        private fun q(s: String) = JsonString.of(s)
        private fun list(ids: List<String>) = ids.joinToString(",", "[", "]") { q(it) }

        fun setEnabled(on: Boolean): String = "{\"enabled\":$on}"

        fun setPort(port: Long): String = "{\"port\":$port}"

        /** 手机端新建令牌：低风险 scope、无私有 Bot、无高风险确认（设计决策 phone-write-scope）。 */
        fun create(name: String, scopes: List<String>, targetScope: String, botIds: List<String>, roomIds: List<String>): String =
            "{\"name\":${q(name)},\"scopes\":${list(scopes)},\"targetScope\":${q(targetScope)}," +
                "\"botIds\":${list(botIds)},\"roomIds\":${list(roomIds)}}"

        fun revoke(keyId: String): String = "{\"keyId\":${q(keyId)}}"

        fun audit(limit: Int, offset: Int): String = "{\"limit\":$limit,\"offset\":$offset}"
    }

    const val SET = "api-set"
    const val TOKEN_CREATE = "api-token-create"
    const val TOKEN_REVOKE = "api-token-revoke"
    const val AUDIT = "api-audit"
}

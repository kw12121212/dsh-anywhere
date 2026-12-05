package work.keepwriting.core

/**
 * 本地 Agent（dsbot-local-agents）：local-agents 应答（{available, detected[], custom[], 0.4.3 起另有顶层 profiles[]}）与
 * local-agent-models 应答解码、简短版本、登录状态文案、自定义 Agent 表单校验与参数切分、local-agent-* 请求体；
 * 0.4.3 配置档（dsbot043-local-agent-profiles）：profiles 解码、supportsProfiles 标记、id 规范化后校验（trim+lowercase 再
 * ^[a-z0-9][a-z0-9_-]{0,31}$，服务端 validateProfile 同款，cf. lesson-d91b39）、名称限长 32、profile-add/update/remove 请求体。
 * 0.4.7 订阅配额（dsbot047-local-agent-quota）：detected 条目 supportsQuota 条件键、local-agent-quota 三态应答解码
 * （{status, fetchedAt, groups[{label,description,windows[{window,remainingFraction,resetAt,disabled}]}],
 * unsupportedReason, error}）、请求构造（基础路由 + refresh）与可读降级文案。
 * 复刻 ds-bot 0.4.3 的 src/host/local-agents/index.js（localAgentsEndpoint、profileViewOf、findProfile）与 engines.js
 * （validateProfile、PROFILE_ID_RE、supportsProfile）（tech/dsbot-api 的 local-agent-endpoints）。0.3.6 已有，入口不门控。
 */
object LocalAgents {
    /** 服务端会扫描电脑、运行 CLI 探测或启动 CLI 的端点：长读超时、独立线程。 */
    val SLOW_ENDPOINTS: Set<String> = setOf(
        "local-agents", "local-agent-refresh", "local-agent-models", "local-agent-add",
        "local-agent-profile-add", "local-agent-profile-update", "local-agent-profile-remove",
    )

    const val NAME_MAX = 40

    /** 配置档名称上限（服务端 validateProfile slice(0,32)；自定义 Agent 名称才是 40）。 */
    const val PROFILE_NAME_MAX = 32

    data class Detected(
        val route: String,
        val name: String,
        val path: String?,
        val version: String?,
        val signIn: String?,
        val signedIn: Boolean?,
        val supportsProfiles: Boolean = false,
        /** 0.4.7 订阅配额探测可用（detected 条目条件键；缺省 false——0.4.3- 远端无此键）。 */
        val supportsQuota: Boolean = false,
    )
    data class Custom(val id: String, val name: String, val command: String, val args: List<String>, val route: String?, val available: Boolean)

    /** 0.4.7 local-agent-quota 应答：三态（ok 带 groups；unsupported 带 unsupportedReason；error 带 error 键），全部字段容错缺省。 */
    data class QuotaWindow(val window: String, val remainingFraction: Double?, val resetAt: String?, val disabled: Boolean)
    data class QuotaGroup(val label: String, val description: String?, val windows: List<QuotaWindow>)
    data class Quota(
        val status: String,
        val fetchedAt: String?,
        val groups: List<QuotaGroup>,
        val unsupportedReason: String?,
        val error: String?,
    ) {
        val isOk: Boolean get() = status == "ok"
    }

    /** 0.4.3 配置档条目（profileViewOf）：configDir 为实际生效目录、customConfigDir 为用户自设（null 即宿主托管）、env 只读展示。 */
    data class Profile(
        val id: String,
        val baseRoute: String,
        val route: String,
        val name: String,
        val displayName: String,
        val configDir: String?,
        val customConfigDir: String?,
        val env: Map<String, String>,
        val available: Boolean,
        val signedIn: Boolean?,
    )

    data class View(val available: Boolean, val detected: List<Detected>, val custom: List<Custom>, val profiles: List<Profile> = emptyList())
    data class Model(val id: String, val name: String)

    private fun Json.Value.Object.str(k: String) = (members[k] as? Json.Value.StringValue)?.value
    private fun Json.Value.Object.objects(k: String) = ((members[k] as? Json.Value.Array)?.items ?: emptyList()).mapNotNull { it as? Json.Value.Object }

    /** local-agents / local-agent-refresh 应答；不是对象时 null。available 缺省视为可用（只有明确 false 才不可用）；0.3.10 无 profiles 键时为空表。 */
    fun decode(value: Json.Value?): View? {
        val o = value as? Json.Value.Object ?: return null
        return View(
            available = (o.members["available"] as? Json.Value.BoolValue)?.value != false,
            detected = o.objects("detected").mapNotNull { d ->
                val route = d.str("route")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
                Detected(
                    route, d.str("name") ?: route, d.str("path")?.takeIf { it.isNotEmpty() }, d.str("version")?.takeIf { it.isNotEmpty() },
                    d.str("signIn")?.takeIf { it.isNotBlank() }, (d.members["signedIn"] as? Json.Value.BoolValue)?.value,
                    (d.members["supportsProfiles"] as? Json.Value.BoolValue)?.value == true,
                    (d.members["supportsQuota"] as? Json.Value.BoolValue)?.value == true,
                )
            },
            custom = o.objects("custom").mapNotNull { c ->
                val id = c.str("id")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
                Custom(
                    id, c.str("name") ?: id, c.str("command").orEmpty(),
                    ((c.members["args"] as? Json.Value.Array)?.items ?: emptyList()).mapNotNull { (it as? Json.Value.StringValue)?.value },
                    c.str("route"), (c.members["available"] as? Json.Value.BoolValue)?.value != false,
                )
            },
            profiles = o.objects("profiles").mapNotNull(::decodeProfile),
        )
    }

    /** profiles 条目（profileViewOf 键集的解码子集：UI 只需 id/baseRoute/route/name/displayName/configDir/
     *  customConfigDir/env/available/signedIn；path/version/signIn 属 CLI 条目信息，由 detected 列表承载）。 */
    fun decodeProfile(value: Json.Value?): Profile? {
        val o = value as? Json.Value.Object ?: return null
        val id = o.str("id")?.takeIf { it.isNotEmpty() } ?: return null
        val baseRoute = o.str("baseRoute")?.takeIf { it.isNotEmpty() } ?: return null
        val route = o.str("route")?.takeIf { it.isNotEmpty() } ?: return null
        return Profile(
            id, baseRoute, route,
            name = o.str("name")?.takeIf { it.isNotBlank() } ?: id,
            displayName = o.str("displayName")?.takeIf { it.isNotBlank() } ?: "",
            configDir = o.str("configDir")?.takeIf { it.isNotBlank() },
            customConfigDir = o.str("customConfigDir")?.takeIf { it.isNotBlank() },
            env = (o.members["env"] as? Json.Value.Object)?.members?.mapNotNull { (k, v) ->
                (v as? Json.Value.StringValue)?.value?.let { k to it }
            }?.toMap() ?: emptyMap(),
            available = (o.members["available"] as? Json.Value.BoolValue)?.value != false,
            signedIn = (o.members["signedIn"] as? Json.Value.BoolValue)?.value,
        )
    }

    /** local-agent-models 应答。 */
    fun models(value: Json.Value?): List<Model> =
        ((value as? Json.Value.Array)?.items ?: emptyList()).mapNotNull { v ->
            val o = v as? Json.Value.Object ?: return@mapNotNull null
            val id = o.str("id")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            Model(id, o.str("name")?.takeIf { it.isNotEmpty() } ?: id)
        }

    private fun Json.Value.Object.dbl(k: String): Double? =
        (members[k] as? Json.Value.NumberValue)?.raw?.toDoubleOrNull()

    /** 0.4.7 local-agent-quota 应答；非对象或无 status 为 null（调用方按读取失败处理）。 */
    fun decodeQuota(value: Json.Value?): Quota? {
        val o = value as? Json.Value.Object ?: return null
        val status = o.str("status")?.takeIf { it.isNotEmpty() } ?: return null
        return Quota(
            status = status,
            fetchedAt = o.str("fetchedAt")?.takeIf { it.isNotBlank() },
            groups = o.objects("groups").mapNotNull { g ->
                val label = g.str("label")?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
                QuotaGroup(
                    label,
                    g.str("description")?.takeIf { it.isNotBlank() },
                    g.objects("windows").mapNotNull { w ->
                        val window = w.str("window")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
                        QuotaWindow(window, w.dbl("remainingFraction"), w.str("resetAt")?.takeIf { it.isNotBlank() }, (w.members["disabled"] as? Json.Value.BoolValue)?.value == true)
                    },
                )
            },
            unsupportedReason = o.str("unsupportedReason")?.takeIf { it.isNotBlank() },
            error = o.str("error")?.takeIf { it.isNotBlank() },
        )
    }

    /** local-agent-quota 的 route 参数：条目 route 去本地前缀与配置档后缀（local-antigravity@work → antigravity）。 */
    fun baseRouteForQuota(route: String): String = route.removePrefix("local-").substringBefore('@')

    /** unsupported/error 状态的可读降级（status=ok 且有可显示窗口时为 null）。 */
    fun quotaStatusText(q: Quota): String? = when (q.status) {
        "ok" -> if (q.groups.all { it.windows.isEmpty() }) I18n.tr("没有可用的配额信息。", "No quota information available.") else null
        "unsupported" -> when (q.unsupportedReason) {
            "engine" -> I18n.tr("该引擎不支持配额探测。", "This engine does not support quota probing.")
            "unavailable" -> I18n.tr("未在电脑上检出该 CLI，无法探测配额。", "The CLI was not detected on the computer; quota cannot be probed.")
            "version" -> I18n.tr("该 CLI 版本过旧，不支持配额探测。", "The CLI is too old to probe quota.")
            else -> I18n.tr("此 Agent 不支持配额探测。", "This agent does not support quota probing.")
        }
        else -> when (q.error) {
            "timeout" -> I18n.tr("配额探测超时，请稍后再试。", "Quota probing timed out. Try again later.")
            "probe-failed" -> I18n.tr("配额探测失败，请稍后再试。", "Quota probing failed. Try again later.")
            "invalid-response" -> I18n.tr("CLI 的配额应答无法识别。", "The CLI quota answer could not be read.")
            else -> I18n.tr("配额探测出错，请稍后再试。", "Quota probing failed. Try again later.")
        }
    }

    /** 简短版本（网页端 shortVersion）：去掉结尾括号说明与开头的程序名。 */
    fun shortVersion(version: String?): String {
        if (version.isNullOrBlank()) return ""
        return version.replace(Regex("\\s*\\([^)]*\\)\\s*$"), "").replace(Regex("^[a-z][\\w-]*\\s+(?=v?\\d)", RegexOption.IGNORE_CASE), "").trim()
    }

    /** 登录状态文案：已登录 / 未登录 / 未知（null）。 */
    fun signInText(d: Detected): String? = when (d.signedIn) {
        true -> I18n.tr("已登录", "Signed in")
        false -> I18n.tr("未登录", "Not signed in")
        null -> null
    }

    /** 可以提示登录（有登录命令且尚未确认已登录）。 */
    fun canSignIn(d: Detected): Boolean = d.signIn != null && d.signedIn != true

    /** 命令与参数的显示文本。 */
    fun commandLine(c: Custom): String = (listOf(c.command) + c.args).joinToString(" ")

    /** 参数按空白切分（网页端 AgentForm）。 */
    fun splitArgs(text: String): List<String> = text.split(Regex("\\s+")).filter { it.isNotEmpty() }

    private val PROGRAM = Regex("^[\\w.-]+$")
    private val DRIVE = Regex("^[A-Za-z]:[\\\\/]")

    /** 自定义 Agent 的本地预校验（上游 validateCustom）；通过时 null。 */
    fun formProblem(name: String, command: String, args: String): String? {
        val cmd = command.trim()
        return when {
            name.trim().isEmpty() -> I18n.tr("填写名称", "Name is required")
            cmd.isEmpty() || cmd.any { it.isWhitespace() } || !(cmd.startsWith("/") || cmd.startsWith("~/") || DRIVE.containsMatchIn(cmd) || PROGRAM.matches(cmd)) ->
                I18n.tr("命令须为程序名、绝对路径或 ~/ 路径", "Command must be a program name, an absolute path, or a ~/path")
            args.contains('\n') || args.contains('\r') || args.contains('\u0000') -> I18n.tr("参数不能包含换行", "Arguments must not contain newlines")
            else -> null
        }
    }

    /** 请求体（local-agents/index.js localAgentsEndpoint 的参数，源码核对）。 */
    object Requests {
        private fun q(s: String) = JsonString.of(s)
        private fun form(name: String, command: String, args: String) =
            "\"name\":" + q(name.trim().take(NAME_MAX)) + ",\"command\":" + q(command.trim()) + ",\"args\":[" + splitArgs(args).joinToString(",") { q(it) } + "]"
        fun list() = "{}"
        fun refresh() = "{}"
        fun models(route: String) = "{\"route\":" + q(route) + "}"

        /** 0.4.7 local-agent-quota：route 为基础路由（baseRouteForQuota）；refresh=true 绕过服务端 60 秒缓存。 */
        fun quota(route: String, refresh: Boolean) = "{\"route\":" + q(baseRouteForQuota(route)) + ",\"refresh\":$refresh}"
        fun add(name: String, command: String, args: String) = "{" + form(name, command, args) + "}"
        fun update(id: String, name: String, command: String, args: String) = "{\"id\":" + q(id) + "," + form(name, command, args) + "}"
        fun remove(id: String) = "{\"id\":" + q(id) + "}"

        /** 0.4.3 配置档：手机端只发 id 与名称（configDir/env 缺省由宿主用托管目录）；id 留空则省略键，服务端按名称 slug 生成。 */
        fun profileAdd(baseRoute: String, id: String, name: String): String =
            "{\"baseRoute\":" + q(baseRoute) + (normalizeProfileId(id).takeIf { it.isNotEmpty() }?.let { ",\"id\":" + q(it) } ?: "") +
                ",\"name\":" + q(name.trim().take(PROFILE_NAME_MAX)) + "}"
        fun profileUpdate(baseRoute: String, id: String, name: String): String =
            "{\"baseRoute\":" + q(baseRoute) + ",\"id\":" + q(normalizeProfileId(id)) + ",\"name\":" + q(name.trim().take(PROFILE_NAME_MAX)) + "}"
        fun profileRemove(baseRoute: String, id: String): String =
            "{\"baseRoute\":" + q(baseRoute) + ",\"id\":" + q(normalizeProfileId(id)) + "}"
    }

    /** 配置档 id 规范化（服务端 validateProfile 同款：去首尾空白 + 转小写）后再校验。 */
    private val PROFILE_ID_RE = Regex("^[a-z0-9][a-z0-9_-]{0,31}$")

    fun normalizeProfileId(input: String): String = input.trim().lowercase()

    fun isProfileIdValid(input: String): Boolean = PROFILE_ID_RE.matches(normalizeProfileId(input))

    /** 配置档表单本地预校验（validateProfile 拒绝形态）；通过时 null。id 留空表示由名称生成（合法）。 */
    fun profileProblem(id: String, name: String): String? {
        val trimmedName = name.trim()
        val normalizedId = normalizeProfileId(id)
        return when {
            trimmedName.isEmpty() -> I18n.tr("填写名称", "Name is required")
            normalizedId.isNotEmpty() && !PROFILE_ID_RE.matches(normalizedId) ->
                I18n.tr("id 以小写字母或数字开头，仅含小写字母、数字、- 与 _（不超过 32 字符）", "The ID starts with a lowercase letter or digit and uses only a-z, 0-9, -, _ (up to 32 characters)")
            else -> null
        }
    }
}

package work.keepwriting.core.spike

import work.keepwriting.core.Json
import work.keepwriting.core.DsbotVersions

/**
 * DS-Bot 0.4.7 兼容基线探针组（dsbot-compat-047），全部只读或写入前被拒：
 *  - update-check 读数断言已测基准 DsbotVersions.BASELINE_DS_BOT（dsh 读数只登记不重复断言）；
 *  - state 新键只读：顶层 memoryReview/memoryReviewAvailable（布尔）、live.work.delegations（对象）、
 *    imageLimits 的 0.4.7 可选键 maxImagesPerMessage/maxMessageImageBytes（host 注入才有）、
 *    bots[].cleanParts 条件键（缺省即无干净分段，存在须为数组）；
 *  - local-agents（READS）detected 条目的 supportsQuota 键（0.4.7 新增，缺省视为旧远端）；
 *  - 0.4.5 起退役端点的错误形态：bot-move-to-background / bot-stop-task / bot-task-send
 *    恒回 bot/unsupported（与参数无关，服务端在任何写入前拒绝）；
 *  - new-part 0.4.7 参数的写入前被拒形态：未知 Bot（manual 链路前置校验）、
 *    clean 无 manual（"This conversation does not need a recovery switch"）；
 *  - folder-mkdir 校验错误形态（bot/error 包络，无专用码）：空 path；
 *  - session-mentions（READS 白名单）：不存在会话的合法请求 → ok 空对象、
 *    超 64 个 seq → bot/invalid。
 * 遵守 spike-write-probes-non-mutating：绝不对真实 Bot 开新段、绝不创建文件夹。
 */
internal class ProbesCompat047(
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
) {
    fun run(stateVal: Json.Value?) {
        versionReadout()
        stateNewKeys(stateVal)
        localAgentsQuotaField()
        retiredEndpoints(stateVal)
        newPartForms(stateVal)
        folderMkdirForms()
        sessionMentionsForms()
    }

    /** update-check 读数同时断言两端已测基准（DsbotVersions.BASELINE_DS_BOT 与 BASELINE_DSH）；任一漂移本探针 FAIL 即为升级信号。 */
    private fun versionReadout() {
        val res = try {
            post("update-check", "{}")
        } catch (e: Exception) {
            fail("c047-update-check", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        dumpJson("60-c047-update-check", res)
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val value = root?.members?.get("value") as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val current = (value?.members?.get("current") as? Json.Value.StringValue)?.value
        val dsh = ((value?.members?.get("dsh") as? Json.Value.Object)?.members?.get("current") as? Json.Value.StringValue)?.value
        if (ok != true || current == null) {
            fail("c047-update-check", "update-check 不可用：HTTP ${res.status} ok=$ok current=$current")
            return
        }
        if (current == DsbotVersions.BASELINE_DS_BOT && dsh == DsbotVersions.BASELINE_DSH) {
            pass("c047-update-check", "current=$current（与已测基准一致）dsh.current=$dsh")
        } else {
            fail(
                "c047-update-check",
                "current=${current ?: "<缺>"}（基准 ${DsbotVersions.BASELINE_DS_BOT}）dsh.current=${dsh ?: "<缺>"}（基准 ${DsbotVersions.BASELINE_DSH}）：远端与已测基准不一致，需复验兼容性",
            )
        }
    }

    /** state 新键只读登记：0.4.7 必有键缺失即 FAIL；可选键缺省降级为 INFO。 */
    private fun stateNewKeys(stateVal: Json.Value?) {
        val state = stateVal as? Json.Value.Object ?: run {
            fail("c047-state-keys", "state 不可用")
            return
        }
        val memoryReview = state.members["memoryReview"]
        val memoryReviewAvailable = state.members["memoryReviewAvailable"]
        val delegations = (state.members["work"] as? Json.Value.Object)?.members?.get("delegations")
        if (memoryReview is Json.Value.BoolValue && memoryReviewAvailable is Json.Value.BoolValue) {
            pass(
                "c047-state-memory-review",
                "memoryReview=${memoryReview.value} memoryReviewAvailable=${memoryReviewAvailable.value}",
            )
        } else {
            fail("c047-state-memory-review", "0.4.7 必有键缺失：memoryReview/memoryReviewAvailable")
        }
        if (delegations is Json.Value.Object) {
            val sample = delegations.members.entries.firstOrNull()?.let { (room, list) ->
                "$room→${(list as? Json.Value.Array)?.items?.size ?: 0} 条"
            } ?: "空"
            pass("c047-state-delegations", "live.work.delegations 对象（$sample）")
        } else {
            fail("c047-state-delegations", "0.4.7 必有键缺失：work.delegations")
        }
        val limits = state.members["imageLimits"] as? Json.Value.Object
        val perMessage = limits?.members?.get("maxImagesPerMessage")
        val messageBytes = limits?.members?.get("maxMessageImageBytes")
        when {
            limits == null -> info("c047-image-limits", "跳过：state 无 imageLimits（0.4.3 前远端）")
            perMessage is Json.Value.NumberValue && messageBytes is Json.Value.NumberValue ->
                pass("c047-image-limits", "maxFileBytes=${(limits.members["maxFileBytes"] as? Json.Value.NumberValue)?.raw} maxImagesPerMessage=${perMessage.raw} maxMessageImageBytes=${messageBytes.raw}")
            else -> info("c047-image-limits", "imageLimits 存在但可选键缺省（host 未注入 maxImagesPerMessage/maxMessageImageBytes）")
        }
        val bots = (state.members["bots"] as? Json.Value.Array)?.items.orEmpty()
        val cleanPartsForms = bots.mapNotNull { b ->
            val cp = (b as? Json.Value.Object)?.members?.get("cleanParts") ?: return@mapNotNull null
            if (cp is Json.Value.Array) "array(${cp.items.size})" else "非数组"
        }.toSet()
        if ("非数组" in cleanPartsForms) {
            fail("c047-clean-parts", "cleanParts 形态异常：$cleanPartsForms")
        } else {
            val withClean = cleanPartsForms.count { it != "array(0)" }
            pass("c047-clean-parts", "bots=${bots.size} 含 cleanParts 非空的 Bot=$withClean（缺省即无干净分段，容忍）")
        }
    }

    /** local-agents（READS）detected 条目键集：0.4.7 起含 supportsQuota。 */
    private fun localAgentsQuotaField() {
        val res = try {
            post("local-agents", "{}")
        } catch (e: Exception) {
            fail("c047-local-agents", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val value = root?.members?.get("value") as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        if (ok != true || value == null) {
            info("c047-local-agents", "local-agents 不可用（旧远端或未装本地 Agent 服务）")
            return
        }
        val detected = (value.members["detected"] as? Json.Value.Array)?.items.orEmpty()
        val keySets = detected.mapNotNull { (it as? Json.Value.Object)?.members?.keys?.sorted()?.joinToString(",") }.toSet()
        val withQuota = detected.count { (it as? Json.Value.Object)?.members?.containsKey("supportsQuota") == true }
        if (detected.isEmpty()) {
            info("c047-local-agents", "detected 为空（宿主无本地 CLI）")
        } else if (withQuota == detected.size) {
            pass("c047-local-agents", "detected=${detected.size} 全部含 supportsQuota；键集=$keySets")
        } else {
            info("c047-local-agents", "detected=${detected.size} 含 supportsQuota=$withQuota（旧远端缺省 tolerated）")
        }
    }

    /** 0.4.5 起退役端点：任意参数恒回 bot/unsupported（写入前拒绝，无副作用）。 */
    private fun retiredEndpoints(stateVal: Json.Value?) {
        val botId = firstBotId(stateVal) ?: "bot-nope"
        val idJson = work.keepwriting.core.JsonString.of(botId)
        for ((label, endpoint, payload) in listOf(
            Triple("move-to-background", "bot-move-to-background", """{"botId":$idJson}"""),
            Triple("stop-task", "bot-stop-task", """{"botId":$idJson,"id":"spike-none"}"""),
            Triple("task-send", "bot-task-send", """{"botId":$idJson,"id":"spike-none","text":"x"}"""),
        )) {
            val res = try {
                post(endpoint, payload)
            } catch (e: Exception) {
                fail("c047-retired-$label", "请求异常 ${e.javaClass.simpleName}")
                return
            }
            dumpJson("60-c047-retired-$label", res)
            val root = Json.parse(res.bodyText()) as? Json.Value.Object
            val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
            val err = root?.members?.get("error") as? Json.Value.Object
            val code = (err?.members?.get("code") as? Json.Value.StringValue)?.value
            val msg = (err?.members?.get("message") as? Json.Value.StringValue)?.value
            val line = "POST $endpoint → HTTP ${res.status} ok=$ok error.code=$code message=${Sanitize.plain(msg ?: "", "err")}"
            if (res.status == 200 && ok == false && code == "bot/unsupported") {
                pass("c047-retired-$label", line)
            } else {
                fail("c047-retired-$label", "预期 bot/unsupported（0.4.5+ 退役）：$line")
            }
        }
    }

    /** new-part 0.4.7 参数的写入前被拒形态：未知 Bot、clean 无 manual。绝不成功开段。 */
    private fun newPartForms(stateVal: Json.Value?) {
        probeRejected(
            "new-part-unknown-bot",
            "new-part",
            """{"botId":"bot-nope","manual":true,"clean":true}""",
            setOf("bot/refused"),
        )
        // clean 无 manual：manualAllowed=false 且无溢出/内容拦截等恢复理由 → 拒绝切换
        val botId = firstBotId(stateVal)
        if (botId != null) {
            val idJson = work.keepwriting.core.JsonString.of(botId)
            probeRejected(
                "new-part-clean-needs-manual",
                "new-part",
                """{"botId":$idJson,"clean":true}""",
                setOf("bot/refused"),
            )
        } else {
            info("c047-new-part-clean-needs-manual", "跳过：state 无 Bot")
        }
    }

    /** folder-mkdir 校验错误形态（实测 bot/refused）：空 path。绝不真实创建目录。 */
    private fun folderMkdirForms() {
        val res = try {
            post("folder-mkdir", """{"path":"","name":"spike"}""")
        } catch (e: Exception) {
            fail("c047-folder-mkdir", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        dumpJson("60-c047-folder-mkdir", res)
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val err = root?.members?.get("error") as? Json.Value.Object
        val code = (err?.members?.get("code") as? Json.Value.StringValue)?.value
        val msg = (err?.members?.get("message") as? Json.Value.StringValue)?.value
        val line = "POST folder-mkdir {空 path} → HTTP ${res.status} ok=$ok error.code=$code message=${Sanitize.plain(msg ?: "", "err")}"
        // 旧远端（0.4.3-）无该端点：bot/not-found + Unknown endpoint，按降级登记
        when {
            res.status == 200 && ok == false && (code == "bot/refused" || code == "bot/error") -> pass("c047-folder-mkdir", line)
            res.status == 200 && ok == false && code == "bot/not-found" -> info("c047-folder-mkdir", "旧远端无 folder-mkdir（降级容忍）：$line")
            else -> fail("c047-folder-mkdir", "预期校验拒绝（bot/refused|bot/error）：$line")
        }
    }

    /** session-mentions（READS）：不存在会话合法请求 → ok 空对象；超 64 seq → bot/invalid。 */
    private fun sessionMentionsForms() {
        val over = (1..65).joinToString(",", prefix = "[", postfix = "]") { it.toString() }
        val res = try {
            post("session-mentions", """{"sessionId":"session-spike-nonexistent-047","seqs":$over}""")
        } catch (e: Exception) {
            fail("c047-session-mentions-limit", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        dumpJson("60-c047-session-mentions-limit", res)
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val err = root?.members?.get("error") as? Json.Value.Object
        val code = (err?.members?.get("code") as? Json.Value.StringValue)?.value
        val line = "POST session-mentions {65 seqs} → HTTP ${res.status} ok=$ok error.code=$code"
        when {
            res.status == 200 && ok == false && code == "bot/invalid" -> pass("c047-session-mentions-limit", line)
            res.status == 200 && ok == false && code == "bot/not-found" -> info("c047-session-mentions-limit", "旧远端无 session-mentions（降级容忍）：$line")
            else -> fail("c047-session-mentions-limit", "预期 bot/invalid：$line")
        }
        val res2 = try {
            post("session-mentions", """{"sessionId":"session-spike-nonexistent-047","seqs":[1,2]}""")
        } catch (e: Exception) {
            fail("c047-session-mentions-empty", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        dumpJson("60-c047-session-mentions-empty", res2)
        val root2 = Json.parse(res2.bodyText()) as? Json.Value.Object
        val ok2 = (root2?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val value2 = root2?.members?.get("value") as? Json.Value.Object
        val line2 = "POST session-mentions {不存在会话, seqs[1,2]} → HTTP ${res2.status} ok=$ok2 value=${value2?.members?.keys ?: "-"}"
        when {
            res2.status == 200 && ok2 == true && value2?.members?.isEmpty() == true -> pass("c047-session-mentions-empty", "ok 空对象（查不到的 seq 缺省）")
            res2.status == 200 && ok2 == false && (root2?.members?.get("error") as? Json.Value.Object)
                ?.members?.get("code")?.let { (it as? Json.Value.StringValue)?.value } == "bot/not-found" ->
                info("c047-session-mentions-empty", "旧远端无 session-mentions（降级容忍）")
            else -> fail("c047-session-mentions-empty", "预期 ok 空对象：$line2")
        }
    }

    private fun probeRejected(label: String, endpoint: String, payload: String, expectedCodes: Set<String>) {
        val res = try {
            post(endpoint, payload)
        } catch (e: Exception) {
            fail("c047-$label", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        dumpJson("60-c047-$label", res)
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val err = root?.members?.get("error") as? Json.Value.Object
        val code = (err?.members?.get("code") as? Json.Value.StringValue)?.value
        val msg = (err?.members?.get("message") as? Json.Value.StringValue)?.value
        val safeMsg = if (code in expectedCodes) msg else Sanitize.plain(msg ?: "", "err")
        val line = "POST $endpoint ($label) → HTTP ${res.status} ok=$ok error.code=$code message=$safeMsg"
        when {
            res.status == 200 && ok == false && code in expectedCodes -> pass("c047-$label", line)
            res.status == 200 && ok == false && code == "bot/read-only" -> info("c047-$label", "只读宿主拒绝：$line")
            ok == true -> fail("c047-$label", "意外成功（需核查副作用）：$line")
            else -> fail("c047-$label", "预期 HTTP 200 $expectedCodes：$line")
        }
    }

    private fun firstBotId(stateVal: Json.Value?): String? =
        ((stateVal as? Json.Value.Object)?.members?.get("bots") as? Json.Value.Array)
            ?.items?.firstOrNull()?.let { (it as? Json.Value.Object)?.members?.get("id") as? Json.Value.StringValue }?.value
}

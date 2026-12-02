package work.keepwriting.core.spike

import work.keepwriting.core.ApprovalReview
import work.keepwriting.core.Json

/**
 * 模型代审批状态探针组（dsbot043-approval-review），全部只读或写入前被拒：
 *  - state.approvalReviews：检验 0.4.3 顶层键存在性、条数与条目键集（不打印 Bot/群名、工具与原因正文）；
 *  - state.permissions.options：检验是否包含 value=review 及其键集（含 description）；
 *  - state.prefs.approvalModel：仅记是否设置，不回显模型名；
 *  - set-prefs 写入前被拒：传本地 Agent 路由 local-claude-code/default（channel.js:500 早于 applyPrefs 与 rt.save() 抛出 bot/invalid）
 *    以及非法类型 approvalModel:123（channel.js:499 早于 applyPrefs 与 rt.save() 抛出 bot/invalid）。
 * 遵守 spike-write-probes-non-mutating：不改动真实团队偏好、权限或审批。
 */
internal class ProbesApprovalReview(
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
) {
    fun run(stateVal: Json.Value?) {
        val state = stateVal as? Json.Value.Object
        if (state == null) {
            fail("ar-state", "state 不可用")
            return
        }
        val supported = ApprovalReview.isSupported(state)
        val reviewsArr = state.members["approvalReviews"] as? Json.Value.Array
        val entryKeys = reviewsArr?.items.orEmpty()
            .mapNotNull { (it as? Json.Value.Object)?.members?.keys?.sorted()?.joinToString(",") }
            .toSet()
        val outcomes = reviewsArr?.items.orEmpty()
            .mapNotNull { ((it as? Json.Value.Object)?.members?.get("outcome") as? Json.Value.StringValue)?.value }
            .groupingBy { it }.eachCount()
        info(
            "ar-state-reviews",
            "hasApprovalReviews=$supported count=${reviewsArr?.items?.size ?: -1} entryKeys=$entryKeys outcomes=$outcomes",
        )

        val perms = (state.members["permissions"] as? Json.Value.Object)
            ?.members?.get("options") as? Json.Value.Array
        val permValues = perms?.items.orEmpty()
            .mapNotNull { ((it as? Json.Value.Object)?.members?.get("value") as? Json.Value.StringValue)?.value }
        val reviewOpt = perms?.items.orEmpty()
            .firstOrNull { ((it as? Json.Value.Object)?.members?.get("value") as? Json.Value.StringValue)?.value == ApprovalReview.PERMISSION_VALUE }
            as? Json.Value.Object
        info(
            "ar-permissions",
            "options=$permValues hasReview=${reviewOpt != null} reviewKeys=${reviewOpt?.members?.keys?.sorted()}",
        )

        val prefs = state.members["prefs"] as? Json.Value.Object
        val hasApprovalModel = prefs?.members?.containsKey("approvalModel") == true
        info("ar-prefs-approval-model", "hasApprovalModel=$hasApprovalModel")

        // 写入前被拒探针：仅在远端 state 含 approvalReviews（支持 0.4.3 approvalModel 校验）时发出，
        // 避免在 0.3.10 远端触发未知键忽略并落盘（遵守 spike-probe-precondition 与 spike-write-probes-non-mutating）
        if (supported) {
            recordInvalid("local-agent", """{"approvalModel":"local-claude-code/default"}""")
            recordInvalid("bad-type", """{"approvalModel":123}""")
        } else {
            info("ar-set-prefs", "跳过：远端 state 不含 approvalReviews，不支持 approvalModel 写入前校验")
        }
    }

    private fun recordInvalid(label: String, payload: String) {
        val res = try {
            post("set-prefs", payload)
        } catch (e: Exception) {
            fail("ar-set-prefs-$label", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        dumpJson("47-approval-review-$label", res)
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val err = root?.members?.get("error") as? Json.Value.Object
        val code = (err?.members?.get("code") as? Json.Value.StringValue)?.value
        val msg = (err?.members?.get("message") as? Json.Value.StringValue)?.value
        val line = "POST set-prefs ($label) → HTTP ${res.status} ok=$ok error.code=$code message=$msg"
        when {
            res.status == 200 && ok == false && code == "bot/invalid" -> pass("ar-set-prefs-$label", line)
            res.status == 200 && ok == false && code == "bot/read-only" -> info("ar-set-prefs-$label", "只读宿主拒绝：$line")
            ok == true -> fail("ar-set-prefs-$label", "意外成功（可能已写入偏好，需核查）：$line")
            else -> fail("ar-set-prefs-$label", "预期 HTTP 200 bot/invalid：$line")
        }
    }
}

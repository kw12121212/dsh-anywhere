package work.keepwriting.core.spike

import work.keepwriting.core.Json

/**
 * 0.4.3 外部密钥引用探针组（dsbot043-external-secrets）：
 * 只读登记 secret-refresh-external {}（READS 白名单，网页端刷新按钮同款空参调用）的应答形态，
 * 只读检视 state.secrets 中 external 条目的键集（不打印引用全文，只登记键集与状态值）；
 * 写端点只取在写入之前就被拒的错误形态：secret-set 合法名称 + 非法引用
 * （cleanReference 先于写入）、secret-set 非法名称 + 合法引用（名称校验先于写入）。
 * 严格遵守 spike-write-probes-non-mutating：不保存任何密钥或引用。
 */
internal class ProbesExternalSecrets043(
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
) {
    fun run(stateVal: Json.Value?) {
        inspectState(stateVal)
        refresh()
        // 名称探针取规范化后仍非法的形态（首字符数字）：服务端 normalizeName 会把分隔符转下划线并大写，
        // "bad-name" 这类输入会被规范化为合法名而真实写入（首版探针因此误建过 BAD_NAME，已清理并记录于 FINDINGS）
        record("bad-reference", "secret-set", """{"name":"SPIKE_REF_PROBE","reference":"op://bad ref"}""")
        record("bad-name", "secret-set", """{"name":"9spike-invalid","reference":"op://Dev/db/password"}""")
    }

    /** 只读检视 state.secrets 的 external 条目键集与状态（引用属敏感内容，只登记长度与状态值）。 */
    private fun inspectState(stateVal: Json.Value?) {
        val state = stateVal as? Json.Value.Object
        val secrets = (state?.members?.get("secrets") as? Json.Value.Array)?.items
        if (state == null || secrets == null) {
            info("opsecrets043-state", "跳过：state 或 secrets 不可用")
            return
        }
        val externals = secrets.mapNotNull { it as? Json.Value.Object }.filter { it.members["kind"]?.let { k -> (k as? Json.Value.StringValue)?.value } == "external" }
        val keySets = externals.map { it.members.keys.sorted().joinToString(",") }.toSet()
        val statuses = externals.mapNotNull { (it.members["externalStatus"] as? Json.Value.StringValue)?.value }.toSet()
        val refLens = externals.map { ((it.members["reference"] as? Json.Value.StringValue)?.value ?: "").length }
        pass(
            "opsecrets043-state",
            "secrets 总数=${secrets.size} external=${externals.size} 条目键集=$keySets externalStatus 取值=$statuses 引用长度=$refLens（引用全文不打印）",
        )
    }

    /** 只读登记 secret-refresh-external 空参调用（READS；使服务端解析缓存失效，不落盘）。 */
    private fun refresh() {
        val res = try {
            post("secret-refresh-external", "{}")
        } catch (e: Exception) {
            fail("opsecrets043-refresh", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val value = root?.members?.get("value") as? Json.Value.Object
        info(
            "opsecrets043-refresh",
            "POST secret-refresh-external {} → HTTP ${res.status} ok=$ok value 键=${value?.members?.keys?.sorted().orEmpty()} refreshed=${(value?.members?.get("refreshed") as? Json.Value.BoolValue)?.value}",
        )
        if (ok != true) fail("opsecrets043-refresh", "READS 白名单端点应可达：ok=$ok")
    }

    /** 记录写端点应答形态。这些探针都必须在写入前被拒；ok=true 标 FAIL 以便人工核查。 */
    private fun record(label: String, endpoint: String, payload: String) {
        val res = try {
            post(endpoint, payload)
        } catch (e: Exception) {
            fail("opsecrets043-$label", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val err = root?.members?.get("error") as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val line = "POST $endpoint → HTTP ${res.status} ok=$ok " +
            "error.code=${(err?.members?.get("code") as? Json.Value.StringValue)?.value} " +
            "message=${(err?.members?.get("message") as? Json.Value.StringValue)?.value}"
        if (ok == true) fail("opsecrets043-$label", "意外成功（可能已写入，需人工核查）：$line") else info("opsecrets043-$label", line)
    }
}

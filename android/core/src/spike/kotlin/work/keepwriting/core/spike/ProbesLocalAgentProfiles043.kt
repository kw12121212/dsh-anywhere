package work.keepwriting.core.spike

import work.keepwriting.core.Json

/**
 * 0.4.3 本地 Agent 配置档探针组（dsbot043-local-agent-profiles）：
 * 只读登记 local-agents 应答的顶层 profiles[] 键集与 detected[] 的 supportsProfiles 标记
 * （不打印路径、登录命令或环境变量取值，只登记键集、类型与计数）；
 * 写端点只取在写入之前就被拒的形态（validateProfile/findProfile 先于建目录与保存）：
 * 非法 id（含空格，规范化 trim 后仍非法）、未知 baseRoute、未知条目的 update/remove。
 * 严格遵守 spike-write-probes-non-mutating：不创建、不修改、不删除任何配置档
 * （成功路径会在电脑上建立目录，绝不能用合法载荷探测 ok 分支）。
 */
internal class ProbesLocalAgentProfiles043(
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
) {
    fun run() {
        inspectList()
        record("bad-id", "local-agent-profile-add", """{"baseRoute":"local-claude-code","id":"9spike bad id","name":"Spike"}""")
        record("unknown-base", "local-agent-profile-add", """{"baseRoute":"local-nope","id":"spikeprobe","name":"Spike"}""")
        record("unknown-update", "local-agent-profile-update", """{"baseRoute":"local-claude-code","id":"spike-none","name":"Spike"}""")
        record("unknown-remove", "local-agent-profile-remove", """{"baseRoute":"local-claude-code","id":"spike-none"}""")
    }

    /** 只读登记 local-agents 应答：顶层键、profiles 条目键集、detected 键集（含 supportsProfiles）与计数。 */
    private fun inspectList() {
        val res = try {
            post("local-agents", "{}")
        } catch (e: Exception) {
            fail("oprofiles043-list", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val value = root?.members?.get("value") as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        if (ok != true || value == null) {
            fail("oprofiles043-list", "local-agents 不可用：HTTP ${res.status} ok=$ok")
            return
        }
        val profiles = (value.members["profiles"] as? Json.Value.Array)?.items
        val detected = (value.members["detected"] as? Json.Value.Array)?.items
        val topKeys = value.members.keys.sorted()
        if (profiles == null || detected == null) {
            // 0.3.10 没有顶层 profiles 键：登记后跳过（本探针组只针对 0.4.3）
            info("oprofiles043-list", "顶层键=$topKeys（无 profiles/detected，可能是 0.3.10，跳过）")
            return
        }
        val profileKeySets = profiles.mapNotNull { (it as? Json.Value.Object)?.members?.keys?.sorted()?.joinToString(",") }.toSet()
        val detectedKeySets = detected.mapNotNull { (it as? Json.Value.Object)?.members?.keys?.sorted()?.joinToString(",") }.toSet()
        val supportsCount = detected.count { (it as? Json.Value.Object)?.members?.get("supportsProfiles") is Json.Value.BoolValue }
        pass(
            "oprofiles043-list",
            "local-agents 顶层键=$topKeys profiles=${profiles.size} 条目键集=$profileKeySets detected=${detected.size} " +
                "detected 键集=$detectedKeySets supportsProfiles 布尔项=$supportsCount（路径/登录命令/环境变量取值不打印）",
        )
    }

    /** 记录写端点应答形态。这些探针都必须在写入前被拒；ok=true 标 FAIL 以便人工核查。 */
    private fun record(label: String, endpoint: String, payload: String) {
        val res = try {
            post(endpoint, payload)
        } catch (e: Exception) {
            fail("oprofiles043-$label", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val err = root?.members?.get("error") as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val line = "POST $endpoint → HTTP ${res.status} ok=$ok " +
            "error.code=${(err?.members?.get("code") as? Json.Value.StringValue)?.value} " +
            "message=${(err?.members?.get("message") as? Json.Value.StringValue)?.value}"
        if (ok == true) fail("oprofiles043-$label", "意外成功（可能在电脑上建了目录，需人工核查）：$line") else info("oprofiles043-$label", line)
    }
}

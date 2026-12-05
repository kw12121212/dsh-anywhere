package work.keepwriting.core.spike

import work.keepwriting.core.Json

/**
 * 0.4.3 外部 API 探针组（dsbot043-api-access）：
 * 只读检视 state 顶层 live.api 视图的键集、开关、host、端口、status、lanExposed、openaiCompat、
 * baseUrl 形态与 tokens 条目键集/数量（不打印令牌名称，只统计与键集；视图本身不含令牌明文），
 * 只读登记 api-audit {limit} 的应答键集与条目键集；写端点只取在写入之前就被拒的错误形态：
 * api-set 非法端口（端口校验先于 saveConfig）、api-token-create 空名称（名称校验先于生成令牌）、
 * api-token-create 高风险 scope 不带确认（高风险校验先于写入）、api-token-revoke 不存在的 keyId
 * （reload 后找不到即抛出，不落盘）。严格遵守 spike-write-probes-non-mutating：
 * 不发出任何会写 api-config.json、生成令牌或改开关的请求。
 */
internal class ProbesApi043(
    private val post: (endpoint: String, payload: String) -> SpikeHttp.Response,
) {
    fun run(stateVal: Json.Value?) {
        inspectState(stateVal)
        record("set-bad-port", "api-set", """{"port":70000}""")
        record("create-empty-name", "api-token-create", """{"name":"   "}""")
        record("create-high-risk-no-confirm", "api-token-create", """{"name":"spike","scopes":["team:manage"]}""")
        record("revoke-unknown", "api-token-revoke", """{"keyId":"spike-none-043"}""")
        audit()
    }

    private fun inspectState(stateVal: Json.Value?) {
        val state = stateVal as? Json.Value.Object
        if (state == null) {
            info("api043-state", "跳过：state 不可用")
            return
        }
        val api = state.members["api"] as? Json.Value.Object
        if (api == null) {
            info("api043-state", "跳过：远端 state 不含 api（旧版 DS-Bot）")
            return
        }
        val tokens = (api.members["tokens"] as? Json.Value.Array)?.items.orEmpty()
        val tokenKeys = tokens.mapNotNull { (it as? Json.Value.Object)?.members?.keys?.sorted()?.joinToString(",") }.toSet()
        val hasSecretField = tokens.any { (it as? Json.Value.Object)?.members?.containsKey("hash") == true || (it as? Json.Value.Object)?.members?.containsKey("salt") == true }
        val scopes = (api.members["scopes"] as? Json.Value.Array)?.items
            ?.mapNotNull { (it as? Json.Value.StringValue)?.value }.orEmpty()
        dump("55-api043-live-api", Sanitize.json(Sanitize.serialize(api)))
        val apiVia = state.members["apiVia"]
        pass(
            "api043-state",
            "api 键=${api.members.keys.sorted()} enabled=${api.bool("enabled")} host=${api.str("host")} port=${api.num("port")} " +
                "status=${api.str("status")} lanExposed=${api.bool("lanExposed")} openaiCompat=${api.bool("openaiCompat")} " +
                "baseUrl有=${api.members["baseUrl"] is Json.Value.StringValue} scopes=$scopes tokens=${tokens.size} " +
                "条目键集=$tokenKeys 条目含hash/salt=$hasSecretField apiVia=${if (apiVia is Json.Value.Object) "对象" else apiVia?.javaClass?.simpleName}",
        )
    }

    /** 只读登记 api-audit：应答键集、条目键集与 total（不打印条目原文，脱敏 dump 供夹具）。 */
    private fun audit() {
        val res = try {
            post("api-audit", """{"limit":5}""")
        } catch (e: Exception) {
            fail("api043-audit", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val value = parseOk("api043-audit-ok", res) as? Json.Value.Object ?: return
        val entries = (value.members["entries"] as? Json.Value.Array)?.items.orEmpty()
        val entryKeys = entries.mapNotNull { (it as? Json.Value.Object)?.members?.keys?.sorted()?.joinToString(",") }.toSet()
        dump("55-api043-audit", Sanitize.json(Sanitize.serialize(value)))
        pass(
            "api043-audit",
            "value 键=${value.members.keys.sorted()} entries=${entries.size} total=${value.num("total")} 条目键集=$entryKeys",
        )
    }

    /** 记录写端点应答形态（不打印 value 内容）。这些探针都必须在写入前被拒；ok=true 标 FAIL 以便人工核查。 */
    private fun record(label: String, endpoint: String, payload: String) {
        val res = try {
            post(endpoint, payload)
        } catch (e: Exception) {
            fail("api043-$label", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val err = root?.members?.get("error") as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val line = "POST $endpoint → HTTP ${res.status} ok=$ok " +
            "error.code=${(err?.members?.get("code") as? Json.Value.StringValue)?.value} " +
            "message=${(err?.members?.get("message") as? Json.Value.StringValue)?.value}"
        if (ok == true) fail("api043-$label", "意外成功（可能已写入，需人工核查）：$line") else info("api043-$label", line)
    }
}

private fun Json.Value.Object.str(k: String): String? = (members[k] as? Json.Value.StringValue)?.value
private fun Json.Value.Object.bool(k: String): Boolean? = (members[k] as? Json.Value.BoolValue)?.value
private fun Json.Value.Object.num(k: String): Long? =
    (members[k] as? Json.Value.NumberValue)?.raw?.let { it.toLongOrNull() ?: it.toDoubleOrNull()?.toLong() }

package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * 外部 API 纯逻辑测试（dsbot043-api-access）：
 * 覆盖真实夹具 live-api-043.json（本机 0.4.3 关闭视图实测）与 api-audit-empty-043.json、
 * running/readonly/error 完整视图、缺失与畸形字段的缺省、状态说明派生（对齐 client.js statusHint）、
 * 令牌 meta 与审计条目解码、端口（0–65535）与名称（≤80）校验边界、scope 风险判定、
 * api-token-create 应答的视图与一次性令牌分离及脱敏、目标摘要文案、全部请求体字面值。
 */
class ApiAccessTest {
    private fun obj(text: String) = Json.parse(text) as Json.Value.Object

    private fun stateWith(api: String) = obj("""{"mainBotIds":["m1"],"bots":[{"id":"m1","name":"Main"}],"rooms":[{"id":"r1","name":"Launch"}],"api":$api}""")

    private val running = """
        {
          "enabled": true, "host": "127.0.0.1", "port": 17830, "boundPort": 17830,
          "openaiCompat": true, "lanExposed": false, "status": "running",
          "baseUrl": "http://127.0.0.1:17830", "mcpUrl": "http://127.0.0.1:17830/mcp",
          "openaiUrl": "http://127.0.0.1:17830/compat/openai/v1",
          "endpointPath": "/home/user/.dsh/bot/api-endpoint.json",
          "scopes": ["read", "message", "event:ingest", "memory:write", "approval", "team:manage"],
          "tokens": [
            { "keyId": "aabbccdd", "name": "Claude Code", "prefix": "dsb_live_aabbccdd", "scopes": ["read", "message"], "targetScope": "selected",
              "botIds": ["m1"], "roomIds": ["r1"], "privateBotIds": [], "createdAt": 1764000000000, "expiresAt": null,
              "lastUsedAt": 1764100000000, "paused": false, "revoked": false, "maxConcurrentRuns": 4, "rateLimitPerMin": 120 },
            { "keyId": "11223344", "name": "CI", "prefix": "dsb_live_11223344", "scopes": ["read"], "targetScope": "all_public",
              "botIds": [], "roomIds": [], "privateBotIds": ["p9"], "createdAt": 1764000001000, "expiresAt": 1900000000000,
              "lastUsedAt": null, "paused": true, "revoked": false, "maxConcurrentRuns": 2, "rateLimitPerMin": 60 }
          ]
        }
    """

    @Test
    fun decodesRealOffFixture() {
        val raw = obj(javaClass.getResource("/dsbot/live-api-043.json")!!.readText())
        val view = ApiAccess.decode(raw)
        assertFalse(view.enabled)
        assertEquals(17830L, view.port)
        assertEquals("127.0.0.1", view.host)
        assertEquals("off", view.status)
        assertFalse(view.lanExposed)
        assertFalse(view.openaiCompat)
        assertNull(view.baseUrl)
        assertNull(view.mcpUrl)
        assertNull(view.openaiUrl)
        assertTrue(view.tokens.isEmpty())
        assertEquals(6, view.scopes.size)
        assertEquals(ApiAccess.Status.Off, ApiAccess.status(view))
    }

    @Test
    fun gatesOnFieldPresence() {
        assertTrue(ApiAccess.has(stateWith(running)))
        assertFalse(ApiAccess.has(obj("""{"bots":[]}""")))
        assertFalse(ApiAccess.has(obj("""{"api":null}""")))
        assertFalse(ApiAccess.has(obj("""{"mcp":{"on":true}}""")))
        assertFalse(ApiAccess.has(null))
        assertNull(ApiAccess.view(obj("""{"bots":[]}""")))
    }

    @Test
    fun decodesFullRunningViewWithTokens() {
        val view = ApiAccess.view(stateWith(running))!!
        assertTrue(view.enabled)
        assertTrue(view.running)
        assertEquals("http://127.0.0.1:17830", view.baseUrl)
        assertEquals("http://127.0.0.1:17830/mcp", view.mcpUrl)
        assertEquals("http://127.0.0.1:17830/compat/openai/v1", view.openaiUrl)
        assertEquals(17830L, view.boundPort)
        assertEquals(ApiAccess.Status.Running("http://127.0.0.1:17830"), ApiAccess.status(view))
        val t1 = view.tokens[0]
        assertEquals("aabbccdd", t1.keyId)
        assertEquals("Claude Code", t1.name)
        assertEquals(listOf("read", "message"), t1.scopes)
        assertEquals("selected", t1.targetScope)
        assertEquals(listOf("m1"), t1.botIds)
        assertEquals(listOf("r1"), t1.roomIds)
        assertEquals(1764100000000L, t1.lastUsedAt)
        assertFalse(t1.paused)
        assertEquals(4L, t1.maxConcurrentRuns)
        assertEquals(120L, t1.rateLimitPerMin)
        val t2 = view.tokens[1]
        assertTrue(t2.paused)
        assertEquals("all_public", t2.targetScope)
        assertEquals(listOf("p9"), t2.privateBotIds)
        assertEquals(1900000000000L, t2.expiresAt)
        assertEquals(2L, t2.maxConcurrentRuns)
        assertEquals(60L, t2.rateLimitPerMin)
    }

    @Test
    fun malformedFieldsFallBackToDefaults() {
        val view = ApiAccess.decode(
            obj(
                """{"enabled":"yes","host":5,"port":"8000","status":"weird","tokens":[1,{"name":"no keyId"},{"keyId":"  "},{"keyId":"k9"}]}""",
            ),
        )
        assertFalse(view.enabled)
        assertEquals("127.0.0.1", view.host)
        assertEquals(ApiAccess.DEFAULT_PORT, view.port)
        assertEquals("off", view.status)
        assertEquals(1, view.tokens.size)
        assertEquals("k9", view.tokens[0].keyId)
        // 空对象：全部缺省（对齐 client.js OFF 常量）
        val empty = ApiAccess.decode(obj("{}"))
        assertEquals("127.0.0.1", empty.host)
        assertEquals(ApiAccess.DEFAULT_PORT, empty.port)
        assertEquals("off", empty.status)
        assertTrue(empty.scopes.isEmpty())
        assertTrue(empty.tokens.isEmpty())
        // 越界端口回落缺省
        assertEquals(ApiAccess.DEFAULT_PORT, ApiAccess.decode(obj("""{"port":70000}""")).port)
    }

    @Test
    fun statusFollowsWebPrecedence() {
        val base = ApiAccess.view(stateWith(running))!!
        // readonly 优先
        assertEquals(
            ApiAccess.Status.Readonly("primary window"),
            ApiAccess.status(base.copy(status = "readonly", readOnly = "primary window")),
        )
        assertEquals(ApiAccess.Status.Readonly(null), ApiAccess.status(base.copy(status = "readonly", readOnly = null)))
        // error 次之（带原因）
        assertEquals(
            ApiAccess.Status.Error("Port 17830 on 127.0.0.1 is already in use"),
            ApiAccess.status(base.copy(status = "error", error = "Port 17830 on 127.0.0.1 is already in use")),
        )
        assertEquals(ApiAccess.Status.Error(""), ApiAccess.status(base.copy(status = "error", error = null)))
        // running 无 baseUrl 也成立（视图容错）
        assertEquals(ApiAccess.Status.Running(null), ApiAccess.status(base.copy(baseUrl = null)))
        // off
        assertEquals(ApiAccess.Status.Off, ApiAccess.status(base.copy(status = "off", enabled = false)))
    }

    @Test
    fun parsesPortWithinServerRange() {
        assertEquals(0L, ApiAccess.parsePort("0")) // 0 表示随机端口（api-set 契约允许）
        assertEquals(17830L, ApiAccess.parsePort(" 17830 "))
        assertEquals(65535L, ApiAccess.parsePort("65535"))
        assertNull(ApiAccess.parsePort("65536"))
        assertNull(ApiAccess.parsePort("-1"))
        assertNull(ApiAccess.parsePort(""))
        assertNull(ApiAccess.parsePort("17830.5"))
        assertNull(ApiAccess.parsePort("1 7830"))
        assertNull(ApiAccess.parsePort("99999999999"))
        assertNull(ApiAccess.parsePort("１７８３０")) // 全角数字不接受
        val view = ApiAccess.view(stateWith(running))!!
        assertFalse(ApiAccess.canSavePort("17830", view)) // 未改动
        assertTrue(ApiAccess.canSavePort("0", view))
        assertTrue(ApiAccess.canSavePort("17840", view))
        assertFalse(ApiAccess.canSavePort("70000", view))
    }

    @Test
    fun normalizesNameLikeServer() {
        assertNull(ApiAccess.normalizeName(""))
        assertNull(ApiAccess.normalizeName("   \n"))
        assertEquals("CI script", ApiAccess.normalizeName("  CI script "))
        val long = "a".repeat(81)
        assertEquals("a".repeat(80), ApiAccess.normalizeName(long))
        assertEquals("a".repeat(80), ApiAccess.normalizeName("a".repeat(80)))
        // 第 80 个单元是代理对的高位：少取一个，不留半个字符
        val emoji = "a".repeat(79) + "😀" + "b"
        val cut = ApiAccess.normalizeName(emoji)!!
        assertEquals("a".repeat(79), cut)
        assertFalse(Character.isHighSurrogate(cut.last()))
    }

    @Test
    fun scopeRiskAndTargetSummary() {
        assertTrue(ApiAccess.isHighRisk("approval"))
        assertTrue(ApiAccess.isHighRisk("team:manage"))
        assertFalse(ApiAccess.isHighRisk("read"))
        assertFalse(ApiAccess.isHighRisk("memory:write"))
        assertEquals(listOf("read", "message", "event:ingest", "memory:write"), ApiAccess.LOW_RISK_SCOPES)
        val view = ApiAccess.view(stateWith(running))!!
        val t1 = view.tokens[0]
        assertEquals(I18n.tr("1 个 Bot · 1 个群", "1 Bot · 1 group"), ApiAccess.targetSummary(t1))
        assertEquals(I18n.tr("全部公开 · 1 个私有", "All public · 1 private"), ApiAccess.targetSummary(view.tokens[1]))
        // 无目标
        val none = t1.copy(targetScope = "selected", botIds = emptyList(), roomIds = emptyList(), privateBotIds = emptyList())
        assertEquals(I18n.tr("无目标", "No targets"), ApiAccess.targetSummary(none))
        assertTrue(ApiAccess.tokenHint(t1).endsWith("read, message"))
    }

    @Test
    fun decodesAuditWithPaging() {
        // 真实空审计夹具
        val empty = ApiAccess.decodeAudit(Json.parse(javaClass.getResource("/dsbot/api-audit-empty-043.json")!!.readText()))!!
        assertTrue(empty.entries.isEmpty())
        assertEquals(0L, empty.total)
        assertFalse(empty.hasMore(0))
        val audit = ApiAccess.decodeAudit(
            Json.parse(
                """{"entries":[
                    {"time":1764100000000,"tokenId":"t1","tokenName":"Claude Code","method":"POST","path":"/v1/bots/b1/messages","action":"message","targetKind":"bot","targetId":"b1","targetName":"研究主管","status":200,"durationMs":812},
                    {"time":1764099000000,"method":"GET","path":"/v1/bots","status":404,"durationMs":15},
                    {"time":1764098000000,"tokenName":"CI","method":1,"path":2,"status":"x","durationMs":null}
                ],"total":120}""",
            ),
        )!!
        assertEquals(2, audit.entries.size)
        assertEquals(120L, audit.total)
        val e0 = audit.entries[0]
        assertEquals("POST /v1/bots/b1/messages → 研究主管", ApiAccess.auditLine(e0))
        assertEquals("Claude Code · 812ms", ApiAccess.auditHint(e0))
        assertFalse(e0.statusError)
        val e1 = audit.entries[1]
        assertTrue(e1.statusError)
        assertNull(e1.tokenName)
        assertEquals(I18n.tr("未认证", "Unauthenticated") + " · 15ms", ApiAccess.auditHint(e1))
        // 畸形条目容错：method 非字符串的条目被略去
        assertEquals("GET /v1/bots", ApiAccess.auditLine(e1))
        assertTrue(audit.hasMore(50))
        assertFalse(audit.hasMore(120))
        assertEquals(0L, ApiAccess.decodeAudit(Json.parse("""{"entries":[]}"""))!!.total)
        assertNull(ApiAccess.decodeAudit(Json.parse("""{"total":5}""")))
        assertNull(ApiAccess.decodeAudit(Json.Value.BoolValue(true)))
    }

    @Test
    fun createdSplitsViewMetaAndOneTimeToken() {
        val secret = "dsb_live_99bc6aa1_" + "Q".repeat(43)
        val value = Json.parse(
            """{"token":"$secret","meta":{"keyId":"99bc6aa1","name":"CI","prefix":"dsb_live_99bc6aa1","scopes":["read"],"targetScope":"selected","botIds":["m1"],"roomIds":[],"privateBotIds":[],"createdAt":1,"expiresAt":null,"lastUsedAt":null,"paused":false,"revoked":false},"view":{"enabled":false,"host":"127.0.0.1","port":17830,"status":"off","tokens":[]}}""",
        )
        val created = ApiAccess.decodeCreated(value)!!
        assertEquals("CI", created.meta!!.name)
        assertEquals("off", created.view.status)
        assertEquals(secret, created.token!!.value)
        // 令牌脱敏：toString 与包含它的 data class 都不输出明文
        assertFalse(created.token.toString().contains("Q".repeat(10)))
        assertFalse(created.toString().contains("Q".repeat(10)))
        assertEquals(ApiAccess.SecretToken(secret), created.token)
        // 非 dsb_live_ 前缀、空令牌与缺失令牌都不当作令牌
        assertNull(ApiAccess.decodeCreated(Json.parse("""{"token":"dsb_x","view":{"status":"off","tokens":[]}}"""))!!.token)
        assertNull(ApiAccess.decodeCreated(Json.parse("""{"token":"dsb_live_","view":{"status":"off","tokens":[]}}"""))!!.token)
        assertNull(ApiAccess.decodeCreated(Json.parse("""{"view":{"status":"off","tokens":[]}}"""))!!.token)
        // meta 缺失可容忍、视图缺失不当作创建应答
        assertNotNull(ApiAccess.decodeCreated(Json.parse("""{"token":"$secret","view":{"status":"off","tokens":[]}}""")))
        assertNull(ApiAccess.decodeCreated(Json.parse("""{"token":"$secret"}""")))
        assertNull(ApiAccess.decodeCreated(Json.Value.BoolValue(true)))
        // 写端点视图判定：直返 apiView（api-set）与 {view: apiView} 包装（api-token-revoke）均支持
        assertNull(ApiAccess.decodeValue(null))
        assertNotNull(ApiAccess.decodeValue(Json.parse("""{"status":"off","tokens":[]}""")))
        assertEquals("running", ApiAccess.decodeValue(Json.parse("""{"view":{"status":"running","tokens":[]}}"""))!!.status)
        assertNull(ApiAccess.decodeValue(Json.parse("""{"on":true}""")))
    }

    @Test
    fun requestBodiesMatchWebClientCalls() {
        val r = ApiAccess.Requests
        assertEquals("""{"enabled":true}""", r.setEnabled(true))
        assertEquals("""{"enabled":false}""", r.setEnabled(false))
        assertEquals("""{"port":17840}""", r.setPort(17840))
        assertEquals("""{"port":0}""", r.setPort(0))
        assertEquals(
            """{"name":"CI \"D\"","scopes":["read","message"],"targetScope":"selected","botIds":["m1","m2"],"roomIds":["r1"]}""",
            r.create("CI \"D\"", listOf("read", "message"), "selected", listOf("m1", "m2"), listOf("r1")),
        )
        assertEquals(
            """{"name":"CI","scopes":["read"],"targetScope":"all_public","botIds":[],"roomIds":[]}""",
            r.create("CI", listOf("read"), "all_public", emptyList(), emptyList()),
        )
        assertEquals("""{"keyId":"aabbccdd"}""", r.revoke("aabbccdd"))
        assertEquals("""{"limit":50,"offset":0}""", r.audit(50, 0))
        assertEquals("""{"limit":50,"offset":100}""", r.audit(50, 100))
        assertEquals("api-set", ApiAccess.SET)
        assertEquals("api-token-create", ApiAccess.TOKEN_CREATE)
        assertEquals("api-token-revoke", ApiAccess.TOKEN_REVOKE)
        assertEquals("api-audit", ApiAccess.AUDIT)
    }

    @Test
    fun secretTokenToStringNeverLeaks() {
        val t = ApiAccess.SecretToken("dsb_live_aabbccdd_secretvalue123")
        assertEquals("SecretToken(***)", t.toString())
        val holder = listOf(t)
        assertFalse(holder.toString().contains("dsb_live_aabbccdd_secretvalue123"))
        // 诊断上报同样整段脱敏 dsb_live_ 令牌
        assertFalse(DiagText.sanitize("err token dsb_live_aabbccdd_secretvalue123").contains("secretvalue123"))
    }
}

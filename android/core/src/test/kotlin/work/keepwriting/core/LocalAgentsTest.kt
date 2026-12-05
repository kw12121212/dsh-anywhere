package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

class LocalAgentsTest {
    @BeforeEach
    fun resetLang() {
        I18n.source = null
        I18n.lang = ChatBars.Lang.ZH
    }

    /** 0.3.10 local-agents 应答（index.js freshList：detected 与 customView）。 */
    private val answer = Json.parse(
        """
        {
          "available": true,
          "detected": [
            { "route": "local-claude-code", "name": "Claude Code", "path": "/usr/local/bin/claude", "version": "2.1.3 (Claude Code)", "signIn": "claude login", "signedIn": true },
            { "route": "local-codex-cli", "name": "Codex", "path": "/home/u/.local/bin/codex", "version": "codex-cli 0.48.0", "signIn": "codex login", "signedIn": false },
            { "route": "devin", "name": "Devin", "path": "/opt/devin", "version": null, "signIn": "", "signedIn": null },
            { "name": "no route" }
          ],
          "custom": [
            { "id": "agent-m1", "name": "Gemini ACP", "command": "gemini", "args": ["--experimental-acp"], "route": "local-acp-agent-m1", "available": true },
            { "id": "agent-m2", "name": "Broken", "command": "/opt/missing", "args": [], "route": "local-acp-agent-m2", "available": false },
            { "name": "no id" }
          ]
        }
        """.trimIndent(),
    )

    @Test
    fun `decodes detected and custom agents`() {
        val v = LocalAgents.decode(answer)!!
        assertTrue(v.available)
        assertEquals(listOf("local-claude-code", "local-codex-cli", "devin"), v.detected.map { it.route })
        assertEquals(listOf("agent-m1", "agent-m2"), v.custom.map { it.id })
        assertEquals(listOf("--experimental-acp"), v.custom[0].args)
        assertFalse(v.custom[1].available)
        assertNull(v.detected[2].signIn) // 空登录命令视为无
        assertFalse(LocalAgents.decode(Json.parse("""{"available":false,"detected":[],"custom":[]}"""))!!.available)
        assertTrue(LocalAgents.decode(Json.parse("""{"detected":[],"custom":[]}"""))!!.available)
        assertNull(LocalAgents.decode(Json.parse("[]")))
        assertNull(LocalAgents.decode(null))
    }

    @Test
    fun `short version and sign-in state follow web`() {
        assertEquals("2.1.3", LocalAgents.shortVersion("2.1.3 (Claude Code)"))
        assertEquals("0.48.0", LocalAgents.shortVersion("codex-cli 0.48.0"))
        assertEquals("v1.2", LocalAgents.shortVersion("devin v1.2"))
        assertEquals("", LocalAgents.shortVersion(null))
        val v = LocalAgents.decode(answer)!!
        assertEquals("已登录", LocalAgents.signInText(v.detected[0]))
        assertEquals("未登录", LocalAgents.signInText(v.detected[1]))
        assertNull(LocalAgents.signInText(v.detected[2]))
        assertFalse(LocalAgents.canSignIn(v.detected[0]))
        assertTrue(LocalAgents.canSignIn(v.detected[1]))
        assertFalse(LocalAgents.canSignIn(v.detected[2]))
        assertEquals("gemini --experimental-acp", LocalAgents.commandLine(v.custom[0]))
    }

    @Test
    fun `models answer`() {
        val m = LocalAgents.models(Json.parse("""[{"provider":"claude-code","id":"sonnet","name":"Sonnet"},{"provider":"claude-code","id":"opus"},{"name":"x"}]"""))
        assertEquals(listOf(LocalAgents.Model("sonnet", "Sonnet"), LocalAgents.Model("opus", "opus")), m)
        assertTrue(LocalAgents.models(null).isEmpty())
    }

    @Test
    fun `form validation mirrors validateCustom`() {
        assertEquals("填写名称", LocalAgents.formProblem(" ", "gemini", ""))
        assertEquals("命令须为程序名、绝对路径或 ~/ 路径", LocalAgents.formProblem("a", "my agent", ""))
        assertEquals("命令须为程序名、绝对路径或 ~/ 路径", LocalAgents.formProblem("a", "", ""))
        assertEquals("命令须为程序名、绝对路径或 ~/ 路径", LocalAgents.formProblem("a", "bin/agent", "")) // 相对路径不行
        assertEquals("参数不能包含换行", LocalAgents.formProblem("a", "gemini", "x\ny"))
        assertNull(LocalAgents.formProblem("a", "gemini", "--acp"))
        assertNull(LocalAgents.formProblem("a", "/opt/agent", ""))
        assertNull(LocalAgents.formProblem("a", "~/bin/agent", ""))
        assertNull(LocalAgents.formProblem("a", "C:\\tools\\agent.exe", ""))
        assertNull(LocalAgents.formProblem("a", "my-agent.v2", ""))
        assertEquals(listOf("--a", "b"), LocalAgents.splitArgs("  --a   b "))
        // 评审补充的边界：回车与 NUL、正斜杠盘符、相对与 ~user 路径、无分隔符盘符、命令含制表符
        assertEquals("参数不能包含换行", LocalAgents.formProblem("a", "gemini", "x\ry"))
        assertEquals("参数不能包含换行", LocalAgents.formProblem("a", "gemini", "x\u0000y"))
        assertNull(LocalAgents.formProblem("a", "D:/tools/agent", ""))
        val bad = "命令须为程序名、绝对路径或 ~/ 路径"
        assertEquals(bad, LocalAgents.formProblem("a", "./agent", ""))
        assertEquals(bad, LocalAgents.formProblem("a", "~user/x", ""))
        assertEquals(bad, LocalAgents.formProblem("a", "C:agent", ""))
        assertEquals(bad, LocalAgents.formProblem("a", "my\tagent", ""))
    }

    @Test
    fun `request bodies match upstream endpoints`() {
        val R = LocalAgents.Requests
        assertEquals("{}", R.list())
        assertEquals("{}", R.refresh())
        assertEquals("""{"route":"local-codex-cli"}""", R.models("local-codex-cli"))
        assertEquals("""{"name":"Gemini","command":"gemini","args":["--experimental-acp","-v"]}""", R.add(" Gemini ", " gemini ", "--experimental-acp  -v"))
        assertEquals("""{"name":"G","command":"gemini","args":[]}""", R.add("G", "gemini", " "))
        assertEquals("""{"id":"agent-m1","name":"G2","command":"gemini","args":["acp"]}""", R.update("agent-m1", "G2", "gemini", "acp"))
        assertEquals("""{"id":"agent-m1"}""", R.remove("agent-m1"))
        val longName = R.add("x".repeat(50), "a", "").substringAfter("\"name\":\"").substringBefore("\"")
        assertEquals(40, longName.length) // 名称截 40（同上游 slice(0, 40)）
        assertTrue("local-agent-models" in LocalAgents.SLOW_ENDPOINTS)
        // 0.4.3 配置档：手机端只发 baseRoute/id/name；id 留空则省略键（服务端按名称 slug 生成）
        assertEquals(
            """{"baseRoute":"local-claude-code","id":"work","name":"Work"}""",
            R.profileAdd("local-claude-code", " Work ", " Work "),
        )
        assertEquals("""{"baseRoute":"local-claude-code","name":"Spike"}""", R.profileAdd("local-claude-code", "", "Spike"))
        assertEquals(
            """{"baseRoute":"local-claude-code","id":"work","name":"Work2"}""",
            R.profileUpdate("local-claude-code", "WORK", "Work2"),
        )
        assertEquals("""{"baseRoute":"local-claude-code","id":"work"}""", R.profileRemove("local-claude-code", "work"))
        val longProfileName = R.profileAdd("local-claude-code", "w", "y".repeat(50)).substringAfter("\"name\":\"").substringBefore("\"")
        assertEquals(32, longProfileName.length) // 配置档名称截 32（同上游 slice(0, 32)）
        assertTrue("local-agent-profile-add" in LocalAgents.SLOW_ENDPOINTS)
        assertTrue("local-agent-profile-update" in LocalAgents.SLOW_ENDPOINTS)
        assertTrue("local-agent-profile-remove" in LocalAgents.SLOW_ENDPOINTS)
    }

    @Test
    fun `decodes profiles and supportsProfiles with tolerance`() {
        // 真实夹具回读（本机 0.4.3 实测键集的脱敏样例）
        val fixture = Json.parse(javaClass.getResource("/dsbot/local-agents-profiles-043.json")!!.readText())
        val view = LocalAgents.decode(fixture)!!
        assertTrue(view.available)
        assertEquals(2, view.detected.size)
        assertTrue(view.detected[0].supportsProfiles)
        assertEquals(2, view.profiles.size)
        val work = view.profiles.first { it.id == "work" }
        assertEquals("local-claude-code@work", work.route)
        assertEquals("local-claude-code", work.baseRoute)
        assertTrue(work.signedIn == true)
        assertNull(work.customConfigDir) // 宿主托管
        assertTrue(work.configDir!!.endsWith("claude-code-work"))
        val personal = view.profiles.first { it.id == "personal" }
        assertEquals("/home/user/.claude-personal", personal.customConfigDir)
        assertEquals(mapOf("SPIKE_FLAG" to "1"), personal.env)
        assertTrue(personal.signedIn == false)
        // 0.3.10 应答（无 profiles 键、无 supportsProfiles）：profiles 为空表、supportsProfiles 为 false
        val old = LocalAgents.decode(Json.parse("""{"available":true,"detected":[{"route":"local-codex-cli","name":"Codex","signedIn":false}],"custom":[]}"""))!!
        assertTrue(old.profiles.isEmpty())
        assertFalse(old.detected[0].supportsProfiles)
        // 容错：profiles 条目缺 id/baseRoute/route 丢弃；env 非字符串值丢弃
        val messy = LocalAgents.decode(
            Json.parse(
                """{"detected":[],"custom":[],"profiles":[
                   {"baseRoute":"local-claude-code","id":"a","route":"local-claude-code@a"},
                   {"id":"b"},{"baseRoute":"x"},{"route":"y"},
                   {"baseRoute":"local-claude-code","id":"c","route":"local-claude-code@c","env":{"K":1,"J":"v"}}
                ]}""",
            ),
        )!!
        assertEquals(listOf("a", "c"), messy.profiles.map { it.id })
        assertEquals(mapOf("J" to "v"), messy.profiles[1].env)
    }

    @Test
    fun `profile id validation mirrors server normalization`() {
        // 服务端 validateProfile：id 先 trim+lowercase 再 ^[a-z0-9][a-z0-9_-]{0,31}$（lesson-d91b39：按规范化之后校验）
        assertTrue(LocalAgents.isProfileIdValid("work"))
        assertTrue(LocalAgents.isProfileIdValid(" Work-2 ")) // trim + 转小写后合法
        assertTrue(LocalAgents.isProfileIdValid("a".repeat(32)))
        assertFalse(LocalAgents.isProfileIdValid("a".repeat(33)))
        assertFalse(LocalAgents.isProfileIdValid("9spike bad id")) // 含空格：规范化后仍非法
        assertFalse(LocalAgents.isProfileIdValid("-abc")) // 首字符 -
        assertFalse(LocalAgents.isProfileIdValid("工作")) // 非 ASCII
        assertFalse(LocalAgents.isProfileIdValid("a@b")) // @ 是路由分隔符
        // 表单预校验：名称必填、id 留空合法（由名称生成）、非法 id 提示
        assertNull(LocalAgents.profileProblem("", "Work"))
        assertNull(LocalAgents.profileProblem("work", "Work"))
        assertEquals("填写名称", LocalAgents.profileProblem("work", " "))
        assertEquals("id 以小写字母或数字开头，仅含小写字母、数字、- 与 _（不超过 32 字符）", LocalAgents.profileProblem("9spike bad id", "Work"))
    }

    @Test
    fun `decodes supportsQuota with tolerance`() {
        // 0.4.3- 应答无 supportsQuota 键 → false；0.4.7 条件键 → 布尔
        val old = LocalAgents.decode(answer)!!
        assertTrue(old.detected.all { !it.supportsQuota })
        val v = LocalAgents.decode(
            Json.parse(
                """{"available":true,"detected":[
                   {"route":"local-antigravity","name":"Antigravity","supportsQuota":true},
                   {"route":"local-codex-cli","name":"Codex","supportsQuota":false}]}""",
            ),
        )!!
        assertTrue(v.detected[0].supportsQuota)
        assertFalse(v.detected[1].supportsQuota)
    }

    @Test
    fun `quota request uses base route and refresh`() {
        val R = LocalAgents.Requests
        assertEquals("""{"route":"antigravity","refresh":false}""", R.quota("local-antigravity", refresh = false))
        assertEquals("""{"route":"antigravity","refresh":true}""", R.quota("local-antigravity@work", refresh = true))
        assertEquals("antigravity", LocalAgents.baseRouteForQuota("local-antigravity@work"))
        assertEquals("codex-cli", LocalAgents.baseRouteForQuota("local-codex-cli"))
    }

    @Test
    fun `decodes quota three states with tolerance`() {
        // ok：组/窗口全字段（tech/dsbot-api 0.4.7 实测登记形态，源码核对样例）
        val ok = LocalAgents.decodeQuota(
            Json.parse(
                """{"status":"ok","fetchedAt":"2026-12-06T08:00:00Z","groups":[
                   {"label":"Pro","description":"Subscription plan","windows":[
                     {"window":"5h","remainingFraction":0.42,"resetAt":"2026-12-06T10:00:00Z"},
                     {"window":"weekly","remainingFraction":0.9,"resetAt":"2026-12-12T08:00:00Z","disabled":false}]}]}""",
            ),
        )!!
        assertTrue(ok.isOk)
        assertNull(ok.unsupportedReason)
        assertEquals(1, ok.groups.size)
        assertEquals("Pro", ok.groups[0].label)
        assertEquals(2, ok.groups[0].windows.size)
        assertEquals(0.42, ok.groups[0].windows[0].remainingFraction!!, 1e-9)
        assertFalse(ok.groups[0].windows[0].disabled)
        // unsupported：带原因；groups 可缺省
        val unsup = LocalAgents.decodeQuota(Json.parse("""{"status":"unsupported","unsupportedReason":"engine"}"""))!!
        assertFalse(unsup.isOk)
        assertEquals("engine", unsup.unsupportedReason)
        assertTrue(unsup.groups.isEmpty())
        // error：带错误键
        val err = LocalAgents.decodeQuota(Json.parse("""{"status":"error","error":"timeout"}"""))!!
        assertEquals("timeout", err.error)
        // 容错：非对象 / 缺 status / 窗口缺 remainingFraction（null 而非 0）/ 缺 label 组丢弃
        assertNull(LocalAgents.decodeQuota(null))
        assertNull(LocalAgents.decodeQuota(Json.parse("""{"groups":[]}""")))
        val partial = LocalAgents.decodeQuota(
            Json.parse("""{"status":"ok","groups":[{"label":"G","windows":[{"window":"5h"}]},{"windows":[]}]}"""),
        )!!
        assertNull(partial.groups[0].windows[0].remainingFraction)
        assertEquals(1, partial.groups.size)
    }

    @Test
    fun `quota status degrades readably`() {
        assertTrue(LocalAgents.quotaStatusText(LocalAgents.decodeQuota(Json.parse("""{"status":"ok","groups":[{"label":"G","windows":[]}]}"""))!!)!!.contains("没有"))
        assertNull(LocalAgents.quotaStatusText(LocalAgents.decodeQuota(Json.parse("""{"status":"ok","groups":[{"label":"G","windows":[{"window":"5h"}]}]}"""))!!))
        assertTrue(LocalAgents.quotaStatusText(LocalAgents.decodeQuota(Json.parse("""{"status":"unsupported","unsupportedReason":"engine"}"""))!!)!!.contains("引擎"))
        assertTrue(LocalAgents.quotaStatusText(LocalAgents.decodeQuota(Json.parse("""{"status":"unsupported","unsupportedReason":"unavailable"}"""))!!)!!.contains("检出"))
        assertTrue(LocalAgents.quotaStatusText(LocalAgents.decodeQuota(Json.parse("""{"status":"unsupported","unsupportedReason":"version"}"""))!!)!!.contains("过旧"))
        assertTrue(LocalAgents.quotaStatusText(LocalAgents.decodeQuota(Json.parse("""{"status":"error","error":"timeout"}"""))!!)!!.contains("超时"))
        assertTrue(LocalAgents.quotaStatusText(LocalAgents.decodeQuota(Json.parse("""{"status":"error","error":"invalid-response"}"""))!!)!!.contains("识别"))
        assertTrue(LocalAgents.quotaStatusText(LocalAgents.decodeQuota(Json.parse("""{"status":"error"}"""))!!)!!.contains("出错"))
    }
}

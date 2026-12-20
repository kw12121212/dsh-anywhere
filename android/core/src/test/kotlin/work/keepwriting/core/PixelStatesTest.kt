package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.json
import work.keepwriting.core.PixelSceneTestkit.jsonObj

/**
 * 七态评估（对齐 Electron src/main/scene/states.test.ts 中直接落在 StatusContext 上的用例；
 * 经 buildScene 的场景级断言在 PixelSceneGoldenTest / PixelSceneBuildTest）。
 */
class PixelStatesTest {
    private val spec: SceneSpec = PixelSceneTestkit.loadSceneSpec()

    private val doneTicks: Int = spec.int("states", "states-done", "doneTicks")
    private val doneStatus: String = spec.string("states", "states-done", "doneStatus")

    private data class Inputs(val state: Json.Value.Object, val live: Json.Value.Object)

    /** 一个 Bot b：没有 sectionId，是房间 r1 的成员；r2 的成员是名册外的 x。 */
    private fun baseState(): Json.Value.Object = jsonObj(
        "sections" to listOf(jsonObj("id" to "s1", "name" to "一"), jsonObj("id" to "s2", "name" to "二")),
        "bots" to listOf(jsonObj("id" to "b", "sessionId" to "s-b", "parts" to listOf("p-1"), "name" to "B")),
        "rooms" to listOf(
            jsonObj("id" to "r1", "sectionId" to "s1", "members" to listOf("b")),
            jsonObj("id" to "r2", "sectionId" to "s2", "members" to listOf("x"))
        )
    )

    private fun idleLive(): Json.Value.Object = jsonObj(
        "work" to jsonObj("bots" to jsonObj(), "rooms" to jsonObj(), "delegations" to jsonObj(), "paused" to listOf<Any?>(), "approvals" to listOf<Any?>())
    )

    /** 改一份 JSON 副本（Json 值树不可变：转成可变 Kotlin 树改完再转回）。 */
    private fun Json.Value.Object.changed(block: (MutableMap<String, Any?>) -> Unit): Json.Value.Object {
        @Suppress("UNCHECKED_CAST")
        val tree = PixelSceneTestkit.toJsonAny(this) as MutableMap<String, Any?>
        block(tree)
        return json(tree) as Json.Value.Object
    }

    @Suppress("UNCHECKED_CAST")
    private fun MutableMap<String, Any?>.bot(index: Int): MutableMap<String, Any?> =
        (this["bots"] as MutableList<MutableMap<String, Any?>>)[index]

    @Suppress("UNCHECKED_CAST")
    private fun MutableMap<String, Any?>.work(): MutableMap<String, Any?> = this["work"] as MutableMap<String, Any?>

    private class Context(val status: StatusContext, val roomIds: Set<String>, val sessions: List<String>, val homeRoomId: String?)

    /** 与 buildScene 首帧同一条路：建模 → 状态索引 → 当前房间（work roomId → 活动委派 → 家）。 */
    private fun contextOf(state: Json.Value.Object, live: Json.Value.Object?): Context {
        val model = buildSceneModel(spec, state)
        val status = StatusContext(spec, state, live, model.rooms)
        return Context(status, model.rooms.map { it.roomId }.toSet(), model.sessions["b"] ?: emptyList(), model.homeOf["b"]?.roomId)
    }

    private fun statusOf(
        state: Json.Value.Object,
        live: Json.Value.Object? = idleLive(),
        previousDoneSeen: Map<String, Int>? = null,
        tick: Int = 0
    ): String {
        val context = contextOf(state, live)
        val room = context.status.currentRoomId("b", context.roomIds, context.homeRoomId)
        return context.status.evaluate("b", context.sessions, room, previousDoneSeen, tick).status
    }

    /** 按需打开各状态的触发条件。 */
    private fun conditions(on: Map<String, Boolean>): Inputs {
        var state = baseState()
        var live = idleLive()
        if (on["error"] == true) state = state.changed { it.bot(0)["blocked"] = mapOf("task" to "t1") }
        if (on["offline"] == true) state = state.changed { it.bot(0)["sessionMissing"] = true }
        if (on["paused"] == true) live = live.changed { it.work()["paused"] = listOf(mapOf("to" to "b")) }
        if (on["waiting"] == true) state = state.changed { it["inbox"] = mapOf("items" to listOf(mapOf("botId" to "b"))) }
        if (on["working"] == true) live = live.changed { it.work()["bots"] = mapOf("b" to mapOf<String, Any?>()) }
        if (on["done"] == true) live = live.changed { it.work()["delegations"] = mapOf("r1" to listOf(mapOf("id" to "d1", "botId" to "b", "status" to doneStatus, "startedAt" to 1))) }
        return Inputs(state, live)
    }

    @Test
    fun firstMatchingStatusWinsInSpecPriorityOrder() {
        val all = mapOf("error" to true, "offline" to true, "paused" to true, "waiting" to true, "working" to true, "done" to true)
        val expected = listOf(
            all to "error",
            all - "error" to "offline",
            all - setOf("error", "offline") to "paused",
            all - setOf("error", "offline", "paused") to "waiting",
            all - setOf("error", "offline", "paused", "waiting") to "working",
            mapOf("done" to true) to "done",
            emptyMap<String, Boolean>() to "idle"
        )
        for ((on, status) in expected) {
            val (state, live) = conditions(on)
            assertEquals(status, statusOf(state, live), "$on")
        }
    }

    @Test
    fun priorityIsReadFromTheSpecWithWaitingAboveWorkingAndDone() {
        assertEquals(listOf("error", "offline", "paused", "waiting", "working", "done", "idle"), spec.list("states", "states-priority", "priority"))
        assertEquals(listOf("error", "offline", "paused", "waiting", "working", "done", "idle"), BOT_STATUSES)
        assertEquals(listOf("working", "idle"), AGENT_STATUSES)
        // 调整七个受支持状态的先后是允许的：实现按清单顺序取第一个成立的判定。
        val reordered = StatusContext(PixelSceneTestkit.specWithParam("states", "states-priority", "priority", "idle,working,error"), baseState().changed { it.bot(0)["blocked"] = mapOf("x" to 1) }, null, emptyList())
        assertEquals("error", reordered.evaluate("b", emptyList(), null, null, 0).status)
    }

    @Test
    fun unknownStatusInThePriorityListIsRejected() {
        val error = assertThrows(SceneSpecError::class.java) {
            StatusContext(PixelSceneTestkit.specWithParam("states", "states-priority", "priority", "error,sleeping,idle"), baseState(), null, emptyList())
        }
        assertTrue(error.message?.contains("sleeping") == true, error.message)
    }

    @Test
    fun errorRequiresANonEmptyBlockedOrFailuresObject() {
        assertEquals("idle", statusOf(baseState().changed { it.bot(0)["blocked"] = mapOf<String, Any?>() }))
        assertEquals("error", statusOf(baseState().changed { it.bot(0)["failures"] = mapOf("f1" to mapOf("message" to "x")) }))
        assertEquals("idle", statusOf(baseState().changed { it.bot(0)["failures"] = mapOf<String, Any?>() }))
        assertEquals("idle", statusOf(baseState().changed { it.bot(0)["blocked"] = "yes" }))
    }

    @Test
    fun pausedComesFromDelegationPausesOrTheCurrentRoomsIdlePaused() {
        assertEquals("idle", statusOf(baseState(), idleLive().changed { it.work()["paused"] = listOf(mapOf("to" to "someone-else")) }))
        assertEquals("paused", statusOf(baseState().changed { (it["rooms"] as MutableList<MutableMap<String, Any?>>)[0]["idlePaused"] = true }))
        assertEquals("idle", statusOf(baseState().changed { (it["rooms"] as MutableList<MutableMap<String, Any?>>)[1]["idlePaused"] = true }))
    }

    @Test
    fun workingComesFromWorkBotsRoomRoundsOrActiveDelegations() {
        assertEquals("working", statusOf(baseState(), idleLive().changed { it.work()["bots"] = mapOf("b" to mapOf("roomId" to "r1")) }))
        assertEquals("working", statusOf(baseState(), idleLive().changed { it.work()["rooms"] = mapOf("r2" to listOf(mapOf("botId" to "b"))) }))
        for (entry in listOf(mapOf("id" to "dA", "botId" to "b", "status" to "running", "startedAt" to 1), mapOf("id" to "dA", "botId" to "b", "startedAt" to 1))) {
            assertEquals("working", statusOf(baseState(), idleLive().changed { it.work()["delegations"] = mapOf("r2" to listOf(entry)) }), "$entry")
        }
        for (status in spec.list("visiting", "visiting-delegation", "terminalStatuses")) {
            val live = idleLive().changed {
                it.work()["delegations"] = mapOf("r2" to listOf(mapOf("id" to "dA", "botId" to "b", "status" to status, "startedAt" to 1)))
            }
            assertEquals(if (status == doneStatus) "done" else "idle", statusOf(baseState(), live), status)
        }
    }

    @Test
    fun inboxTakesPrecedenceOverEveryOtherWaitingSource() {
        var state = baseState().changed { it["inbox"] = mapOf("items" to listOf(mapOf("botId" to "other"))) }
        val live = idleLive().changed { it.work()["approvals"] = listOf(mapOf("botId" to "b")) }
        assertEquals("idle", statusOf(state, live))
        state = state.changed { it["inbox"] = mapOf("items" to listOf(mapOf("botId" to "b"))) }
        assertEquals("waiting", statusOf(state, live))
    }

    @Test
    fun withoutInboxEveryWaitingSourceIsChecked() {
        val cases = ArrayList<Triple<Json.Value.Object, Json.Value.Object, String>>()
        fun add(state: Json.Value.Object, live: Json.Value.Object, expected: String) = cases.add(Triple(state, live, expected))
        add(baseState(), idleLive().changed { it.work()["approvals"] = listOf(mapOf("botId" to "b", "answerable" to true)) }, "waiting")
        add(baseState(), idleLive().changed { it.work()["approvals"] = listOf(mapOf("botId" to "b", "answerable" to false)) }, "idle")
        add(baseState(), idleLive().changed { it.work()["approvals"] = listOf(mapOf("botId" to "b", "review" to mapOf("status" to "reviewing"))) }, "idle")
        for (key in listOf("secretRequests", "connectorRequests", "mailRequests")) {
            add(baseState().changed { it[key] = mapOf("b" to listOf(mapOf("id" to "q1", "status" to "pending"))) }, idleLive(), "waiting")
            add(baseState().changed { it[key] = mapOf("b" to listOf(mapOf("id" to "q1", "status" to "answered"))) }, idleLive(), "idle")
        }
        add(baseState(), idleLive().changed { it["learning"] = mapOf("b" to listOf(mapOf("id" to "l1"))) }, "waiting")
        add(baseState(), idleLive().changed { it["learning"] = mapOf("b" to listOf<Any?>()) }, "idle")
        add(baseState(), idleLive().changed { it["browserHolds"] = mapOf("b" to mapOf("callId" to "c1")) }, "waiting")
        add(baseState(), idleLive().changed { it["browserHolds"] = mapOf("b" to mapOf("callId" to "")) }, "idle")
        // 只有合并后的全量对象时 live 传 null，live 键从 state 顶层读取
        assertEquals("waiting", statusOf(baseState().changed { it["browserHolds"] = mapOf("b" to mapOf("callId" to "c1")) }, null))
        for (sessionKey in listOf("s-b", "p-1")) {
            for (key in listOf("questions", "views")) {
                add(baseState().changed { it[key] = mapOf(sessionKey to mapOf("id" to "q")) }, idleLive(), "waiting")
            }
        }
        add(baseState().changed { it["questions"] = mapOf("other-session" to mapOf<String, Any?>()) }, idleLive(), "idle")
        add(baseState(), idleLive().changed { it["userQuestions"] = listOf(mapOf("sessionId" to "p-1")) }, "waiting")
        add(baseState(), idleLive().changed { it["userQuestions"] = listOf(mapOf("sessionId" to "nope")) }, "idle")
        for ((state, live, expected) in cases) assertEquals(expected, statusOf(state, live), "$live")
    }

    private fun doneLive(status: String = doneStatus): Json.Value.Object = idleLive().changed {
        it.work()["delegations"] = mapOf("r1" to listOf(mapOf("id" to "d1", "botId" to "b", "status" to status, "startedAt" to 1)))
    }

    @Test
    fun doneIsFirstObservedAtTheCurrentTickAndKeptForDoneTicks() {
        val context = contextOf(baseState(), doneLive())
        val first = context.status.evaluate("b", context.sessions, "r1", null, 5)
        assertEquals("done", first.status)
        assertEquals(mapOf("d1" to 5), first.doneSeen)
        assertTrue(doneTicks > 0)
        // 差值小于 doneTicks 才算完成，否则落到后续状态
        assertEquals("idle", context.status.evaluate("b", context.sessions, "r1", mapOf("d1" to -doneTicks), 0).status)
        val recent = context.status.evaluate("b", context.sessions, "r1", mapOf("d1" to 1 - doneTicks), 0)
        assertEquals("done", recent.status)
        assertEquals(mapOf("d1" to 1 - doneTicks), recent.doneSeen)
    }

    @Test
    fun doneSeenKeepsOnlyDelegationsStillDone() {
        val context = contextOf(baseState(), doneLive())
        val retained = context.status.evaluate("b", context.sessions, "r1", mapOf("d0" to -1, "d1" to 1 - doneTicks), 0)
        assertEquals(mapOf("d1" to 1 - doneTicks), retained.doneSeen)
        val gone = contextOf(baseState(), doneLive("stopped")).status.evaluate("b", context.sessions, "r1", mapOf("d1" to -1), 0)
        assertEquals(emptyMap<String, Int>(), gone.doneSeen)
        assertEquals("idle", gone.status)
    }

    @Test
    fun activeDelegationPicksTheNewestThenTheSmallestRoomId() {
        fun delegated(vararg entries: Map<String, Any?>): String? {
            val byRoom = LinkedHashMap<String, Any?>()
            for (entry in entries) {
                val room = entry["room"] as String
                val fields = entry - "room" + ("botId" to "b")
                byRoom[room] = (byRoom[room] as List<Any?>? ?: emptyList()) + listOf(fields)
            }
            val context = contextOf(baseState(), idleLive().changed { it.work()["delegations"] = byRoom })
            return context.status.currentRoomId("b", context.roomIds, context.homeRoomId)
        }
        assertEquals("r1", delegated(mapOf("room" to "r2", "id" to "dA", "status" to "running", "startedAt" to 5), mapOf("room" to "r1", "id" to "dB", "status" to "running", "startedAt" to 9)))
        assertEquals("r2", delegated(mapOf("room" to "r2", "id" to "dA", "status" to "running", "startedAt" to 9), mapOf("room" to "r1", "id" to "dB", "status" to "running", "startedAt" to 5)))
        assertEquals("r1", delegated(mapOf("room" to "r2", "id" to "dA", "status" to "running"), mapOf("room" to "r1", "id" to "dB", "status" to "running", "startedAt" to 1)))
        // startedAt 并列时取 roomId 码点最小者；缺失的 startedAt 按 0
        assertEquals("r1", delegated(mapOf("room" to "r2", "id" to "dA", "status" to "running", "startedAt" to 9), mapOf("room" to "r1", "id" to "dB", "status" to "running", "startedAt" to 9)))
        assertEquals("r1", delegated(mapOf("room" to "r2", "id" to "dA", "status" to "running"), mapOf("room" to "r1", "id" to "dB", "status" to "running", "startedAt" to 0)))
        assertEquals("r2", delegated(mapOf("room" to "r2", "id" to "dA", "status" to "running")))
        // 活动委派指向已不存在的房间、或委派已到终态时都不采纳，落回家
        assertEquals("r1", delegated(mapOf("room" to "no-such-room", "id" to "dA", "status" to "running", "startedAt" to 9)))
        for (status in spec.list("visiting", "visiting-delegation", "terminalStatuses")) {
            assertEquals("r1", delegated(mapOf("room" to "r2", "id" to "dA", "status" to status, "startedAt" to 9)), status)
        }
        assertEquals("r2", delegated(mapOf("room" to "no-such-room", "id" to "dA", "status" to "running", "startedAt" to 9), mapOf("room" to "r2", "id" to "dB", "status" to "running", "startedAt" to 1)))
        // 条目缺 botId 或缺 id 时整条不采纳。
        val orphan = contextOf(
            baseState(),
            idleLive().changed {
                it.work()["delegations"] = mapOf("r2" to listOf(mapOf("id" to "dA", "status" to "running", "startedAt" to 9), mapOf("botId" to "b", "status" to "running", "startedAt" to 9)))
            }
        )
        assertEquals("r1", orphan.status.currentRoomId("b", orphan.roomIds, orphan.homeRoomId))
    }

    @Test
    fun roomIdTieBreakIsByCodePointNotUtf16Unit() {
        val state = baseState().changed {
            it["rooms"] = (it["rooms"] as List<Any?>) + listOf(mapOf("id" to "\uD800\uDC00", "members" to listOf<Any?>()), mapOf("id" to "\uE000", "members" to listOf<Any?>()))
        }
        val live = idleLive().changed {
            it.work()["delegations"] = mapOf(
                "\uD800\uDC00" to listOf(mapOf("id" to "dA", "botId" to "b", "status" to "running", "startedAt" to 3)),
                "\uE000" to listOf(mapOf("id" to "dB", "botId" to "b", "status" to "running", "startedAt" to 3))
            )
        }
        assertEquals("\uE000", contextOf(state, live).status.currentRoomId("b", contextOf(state, live).roomIds, "r1"))
    }

    @Test
    fun currentRoomPrefersTheWorkRoomThenDelegationThenHome() {
        assertEquals("r2", contextOf(baseState(), idleLive().changed { it.work()["bots"] = mapOf("b" to mapOf("roomId" to "r2")) }).status.currentRoomId("b", setOf("r1", "r2"), "r1"))
        assertEquals("r1", contextOf(baseState(), idleLive().changed { it.work()["bots"] = mapOf("b" to mapOf("roomId" to "no-such-room")) }).status.currentRoomId("b", setOf("r1", "r2"), "r1"))
        assertEquals(null, contextOf(baseState(), idleLive()).status.currentRoomId("b", setOf("r1", "r2"), null))
    }

    @Test
    fun speakingIsAnIndependentFlagWithRoundShapeRules() {
        fun speakingWith(value: Any?): Boolean = contextOf(
            baseState(),
            idleLive().changed { it.work()["rooms"] = mapOf("r1" to listOf(mapOf("botId" to "b", "speaking" to value))) }
        ).status.isSpeaking("b")
        assertEquals(
            listOf(true, false, true, false, true, false, false, false),
            listOf(true, false, "yes", "", listOf("a"), listOf<Any?>(), null, 3).map(::speakingWith)
        )
        // 发言是独立标志，不是第八个状态：轮次条目本身让 Bot 处于工作中
        val live = idleLive().changed { it.work()["rooms"] = mapOf("r1" to listOf(mapOf("botId" to "b", "speaking" to true))) }
        assertEquals("working", statusOf(baseState(), live))
        assertFalse("speaking" in BOT_STATUSES)
        assertFalse(contextOf(baseState(), idleLive()).status.isSpeaking("b"))
    }

    @Test
    fun agentStatusIsWorkingWhenListedInWorkAgents() {
        val context = contextOf(baseState(), idleLive().changed { it.work()["agents"] = mapOf("a1" to mapOf<String, Any?>()) })
        assertEquals("working", context.status.agentStatus("a1"))
        assertEquals("idle", context.status.agentStatus("a2"))
    }

    @Test
    fun sevenStatusIconKeysMatchTheFrameManifest() {
        // 【适配理由：旧 PixelStatusMapper 的固定优先级（done 高于 waiting）与 scene-spec 的 states-priority 不符，已由 StatusContext 取代；
        //   七态各有一套互不相同的图标键且与 frames.json 登记一致的意图不变】
        val atlas = PixelSceneTestkit.loadAtlas()
        val keys = PixelActorStatus.values().map { it.iconKey }
        assertEquals(7, keys.toSet().size)
        for (status in BOT_STATUSES) {
            assertEquals("icon.$status", PixelActorStatus.valueOf(status.uppercase()).iconKey, status)
            assertEquals("icon.$status", statusIcon(atlas, status)?.image, status)
        }
    }
}

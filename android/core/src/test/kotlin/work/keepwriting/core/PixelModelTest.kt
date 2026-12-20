package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.envelopeValue
import work.keepwriting.core.PixelSceneTestkit.fixturePath
import work.keepwriting.core.PixelSceneTestkit.json
import work.keepwriting.core.PixelSceneTestkit.jsonObj

/** 场景模型：缺字段降级、楼层、名册与 Agent 建模（对齐 Electron src/main/scene/model.test.ts）。 */
class PixelModelTest {
    private val spec: SceneSpec = PixelSceneTestkit.loadSceneSpec()
    private val openFloorId: String = spec.string("model", "model-floors-from-sections", "openFloorId")

    private fun stateOf(fixtureId: String): Json.Value? = envelopeValue(fixturePath(fixtureId, "state"))

    @Test
    fun missingSectionsLeaveOnlyTheOpenFloor() {
        val model = buildSceneModel(spec, stateOf("degrade-missing-fields"))
        assertEquals(listOf(openFloorId to 0), model.floors.map { it.floorId to it.index })
    }

    @Test
    fun roomWithoutSectionIdBelongsToTheOpenFloor() {
        val model = buildSceneModel(spec, stateOf("degrade-missing-fields"))
        assertEquals(listOf("session-room-1" to openFloorId), model.rooms.map { it.roomId to it.floorId })
    }

    @Test
    fun mainBotIdsFallsBackToMainBotId() {
        val model = buildSceneModel(spec, stateOf("degrade-missing-fields"))
        assertEquals(
            listOf("session-bot-a" to true, "session-bot-b" to false),
            model.botFacts.map { it.botId to it.isMainBot }
        )
    }

    @Test
    fun missingNameAndColorAreNullCapabilitiesEmptyHomeHitsStepOne() {
        val model = buildSceneModel(spec, stateOf("degrade-missing-fields"))
        val a = model.factOf["session-bot-a"]
        assertEquals(listOf(null, null, emptyList<String>(), "分析师"), listOf(a?.name, a?.color, a?.capabilities, a?.role))
        assertEquals(
            listOf(
                listOf("session-bot-a", openFloorId, "session-room-1", 1),
                listOf("session-bot-b", openFloorId, "session-room-1", 1)
            ),
            model.homes.map { listOf(it.botId, it.floorId, it.roomId, it.appliedStep) }
        )
    }

    @Test
    fun missingOrMalformedStateDoesNotThrow() {
        val states = listOf(
            null,
            json(42),
            json(emptyList<Any?>()),
            jsonObj("bots" to "x", "rooms" to listOf(null, 3), "sections" to listOf(jsonObj()))
        )
        for (state in states) {
            val degraded = buildSceneModel(spec, state)
            assertEquals(listOf(openFloorId), degraded.floors.map { it.floorId })
            assertEquals(emptyList<SceneRoom>(), degraded.rooms)
            assertEquals(emptyList<SceneHome>(), degraded.homes)
            assertEquals(emptyList<SceneAgent>(), degraded.agents)
        }
    }

    @Test
    fun floorsFollowSectionsArrayAndOpenFloorIsLast() {
        val model = buildSceneModel(
            spec,
            jsonObj(
                "sections" to listOf(
                    jsonObj("id" to openFloorId, "name" to "冒名"),
                    jsonObj("id" to "s1", "name" to "一"),
                    jsonObj("id" to "s1", "name" to "重复"),
                    null,
                    jsonObj("name" to "缺 id")
                ),
                "bots" to emptyList<Any?>(),
                "rooms" to emptyList<Any?>()
            )
        )
        assertEquals(
            listOf(listOf("s1", 0, "一"), listOf(openFloorId, 1, "开放工位区")),
            model.floors.map { listOf(it.floorId, it.index, it.name) }
        )
    }

    @Test
    fun openFloorNameComesFromTheSpec() {
        assertEquals("开放工位区", spec.string("model", "model-floors-from-sections", "openFloorName"))
        assertEquals("开放工位区", buildSceneModel(spec, jsonObj()).floors[0].name)
    }

    @Test
    fun mainBotIdsArrayWinsOverMainBotId() {
        val model = buildSceneModel(
            spec,
            jsonObj(
                "bots" to listOf(jsonObj("id" to "a"), jsonObj("id" to "b")),
                "mainBotIds" to listOf("b"),
                "mainBotId" to "a",
                "rooms" to emptyList<Any?>()
            )
        )
        assertEquals(listOf(false, true), model.botFacts.map { it.isMainBot })
    }

    @Test
    fun ghostMemberHasIdOnlyAndHomeFallsToStepTwo() {
        val model = buildSceneModel(
            spec,
            jsonObj(
                "sections" to listOf(jsonObj("id" to "s1", "name" to "一")),
                "rooms" to listOf(jsonObj("id" to "r1", "sectionId" to "s1", "members" to listOf("ghost", "ghost"))),
                "bots" to emptyList<Any?>()
            )
        )
        val ghost = model.factOf["ghost"]
        assertEquals(listOf(null, null, null, openFloorId), listOf(ghost?.name, ghost?.role, ghost?.color, model.botFloor["ghost"]))
        assertEquals(SceneHome(botId = "ghost", floorId = "s1", roomId = "r1", appliedStep = 2), model.homeOf["ghost"])
        assertEquals(emptyList<String>(), model.openMembers)
    }

    @Test
    fun sessionsAreTheSortedUnionOfSessionIdAndParts() {
        val model = buildSceneModel(
            spec,
            jsonObj("bots" to listOf(jsonObj("id" to "a", "sessionId" to "s2", "parts" to listOf("s1", "s2", ""))), "rooms" to emptyList<Any?>())
        )
        assertEquals(listOf("s1", "s2"), model.sessions["a"])
    }

    @Test
    fun duplicateBotAndRoomIdsKeepTheFirst() {
        val model = buildSceneModel(
            spec,
            jsonObj(
                "bots" to listOf(jsonObj("id" to "a", "name" to "甲"), jsonObj("id" to "a", "name" to "乙")),
                "rooms" to listOf(
                    jsonObj("id" to "r1", "name" to "一", "members" to listOf("a")),
                    jsonObj("id" to "r1", "name" to "二", "members" to emptyList<Any?>())
                )
            )
        )
        assertEquals(1, model.botFacts.size)
        assertEquals("甲", model.factOf["a"]?.name)
        assertEquals(1, model.rooms.size)
        assertEquals("一", model.rooms[0].name)
    }

    @Test
    fun agentsOnlyWithIdFirstOccurrenceSortedByAgentId() {
        val model = buildSceneModel(
            spec,
            jsonObj(
                "agents" to listOf(
                    jsonObj("id" to "z", "sectionId" to "nope"),
                    null,
                    jsonObj("name" to "缺 id"),
                    3,
                    jsonObj("id" to "a", "name" to "甲"),
                    jsonObj("id" to "a", "name" to "重复"),
                    jsonObj("id" to "m", "sectionId" to "")
                )
            )
        )
        assertEquals(
            listOf(SceneAgent("a", "甲"), SceneAgent("m", null), SceneAgent("z", null)),
            model.agents
        )
        assertEquals(emptyList<SceneAgent>(), buildSceneModel(spec, jsonObj("agents" to "not-an-array")).agents)
        assertEquals(
            emptyList<SceneAgent>(),
            buildSceneModel(spec, jsonObj("agents" to listOf(jsonObj("id" to ""), jsonObj("id" to "  ")))).agents
        )
    }

    @Test
    fun homeResolutionHitsAllThreeSteps() {
        val model = buildSceneModel(spec, stateOf("home-resolution"))
        assertEquals(listOf(1, 1, 2, 3, 2, 2), model.homes.map { it.appliedStep })
        // session-bot-d 在名册里、没有任何房间成员：第三步落开放工位区。
        assertEquals(SceneHome("session-bot-d", openFloorId, null, 3), model.homeOf["session-bot-d"])
        assertEquals(listOf("session-bot-d"), model.openMembers)
    }
}

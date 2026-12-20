package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.envelopeValue
import work.keepwriting.core.PixelSceneTestkit.fixturePath

/**
 * 环境生物（对齐 Electron src/main/scene/ambient.test.ts 的模块级用例与 golden.test.ts 的锚点断言；
 * 场景级多 tick 断言在 PixelSceneGoldenTest）。
 */
class PixelAmbientTest {
    private val spec: SceneSpec = PixelSceneTestkit.loadSceneSpec()
    private val rules: AmbientRules = readAmbientRules(spec)

    private fun mutated(id: String, param: String, value: Any?): AmbientRules =
        readAmbientRules(PixelSceneTestkit.specWithParam("ambient", id, param, value))

    private fun townOf(fixtureId: String): PixelFloorLayout {
        val model = buildSceneModel(spec, envelopeValue(fixturePath(fixtureId, "state")))
        return layoutTown(
            readLayoutRules(spec),
            "sec-alpha",
            model.floors.map { it.floorId },
            model.rooms,
            model.openFloorId,
            model.openMembers.size + model.agents.size
        )
    }

    private fun creaturesOf(fixtureId: String, rulesOverride: AmbientRules = rules): Pair<PixelFloorLayout, List<AmbientCreature>> {
        val model = buildSceneModel(spec, envelopeValue(fixturePath(fixtureId, "state")))
        val town = layoutTown(readLayoutRules(spec), "sec-alpha", model.floors.map { it.floorId }, model.rooms, model.openFloorId, model.openMembers.size + model.agents.size)
        return town to deriveAmbient(rulesOverride, town, ambientBlocks(model.floors.map { it.floorId }, model.rooms, model.openFloorId))
    }

    @Test
    fun rulesAreReadFromTheSpec() {
        assertEquals(listOf("cat", "bird"), rules.plazaCreatures)
        assertEquals(listOf("dog", "butterfly"), rules.blockSpeciesCycle)
        assertEquals(listOf("up", "right", "down", "left"), rules.directionOrder)
        assertTrue(rules.hashIdFirst)
        assertEquals(":", rules.hashSeparator)
        assertEquals("down", rules.facingDefault)
        assertEquals(20, rules.stepIntervalTicks)
        assertEquals(listOf("up", "right", "down", "left"), rules.relocateOrder)
        assertEquals(6, rules.lampColumnStride)
        assertEquals(Triple(13, 29, 17), Triple(rules.treeHashX, rules.treeHashY, rules.treeHashModulus))
        assertEquals(mapOf("dog" to "patrol", "butterfly" to "patrol", "cat" to "stationary", "bird" to "stationary"), rules.behaviorOf)
        assertEquals(mapOf("dog" to listOf("corridor", "open-floor", "meadow"), "cat" to listOf("open-floor"), "bird" to listOf("meadow"), "butterfly" to listOf("meadow")), rules.terrainsOf)
        assertEquals(mapOf("dog" to 6, "cat" to 2, "bird" to 2, "butterfly" to 4), rules.radiusOf)
    }

    @Test
    fun unsupportedValuesAreRejected() {
        val cases = listOf(
            Triple("ambient-behavior", "stepIntervalTicks", 0),
            Triple("ambient-behavior", "dogTerrain", "lava"),
            Triple("ambient-behavior", "catRadius", -1),
            Triple("ambient-behavior", "directionOrder", "up,up,down,left"),
            Triple("ambient-behavior", "directionOrder", "up,right,down"),
            Triple("ambient-behavior", "hashInput", "ambientIdstepIndex"),
            Triple("ambient-behavior", "hashInput", "ambientId:ambientId"),
            Triple("ambient-behavior", "hash", "murmur3"),
            Triple("ambient-spawn", "blockSpeciesCycle", "dog,unicorn"),
            Triple("ambient-spawn", "arrayOrder", "id-asc"),
            Triple("ambient-collision", "relocateOrder", "down,up,left"),
            Triple("ambient-collision", "yield", "push"),
            Triple("ambient-anchors", "treeHashModulus", 1),
            Triple("ambient-anchors", "lampColumnStride", 0)
        )
        for ((id, param, value) in cases) {
            val error = assertThrows(SceneSpecError::class.java, { mutated(id, param, value) }, "$id.$param=$value")
            assertTrue(error.message?.contains(param) == true, "$id.$param 应点名参数，实际：${error.message}")
        }
        // hashInput 两部分可以调换先后、分隔符可以换成别的单个非字母字符
        val swapped = mutated("ambient-behavior", "hashInput", "stepIndex@ambientId")
        assertFalse(swapped.hashIdFirst)
        assertEquals("@", swapped.hashSeparator)
    }

    @Test
    fun anchorsMatchTheAmbientActorsFixture() {
        val (town, creatures) = creaturesOf("ambient-actors")
        // 猫在第一张长椅右一格、鸟在最近的树格、狗在支路列与主路交点、蝴蝶在距街区锚点最近的草地
        assertEquals(Cell(1, 21), benchCells(town)[0])
        assertEquals(Cell(2, 21), catAnchor(town))
        assertEquals(Cell(1, 23), birdAnchor(town, rules))
        assertTrue(treeCells(town, rules).contains(Cell(1, 23)))
        assertEquals(listOf("ambient-block-0-dog", "ambient-block-1-butterfly", "ambient-plaza-bird", "ambient-plaza-cat"), creatures.map { it.id })
        assertEquals(listOf("dog", "butterfly", "bird", "cat"), creatures.map { it.species })
        assertNotNull(creatures.first { it.id == "ambient-block-0-dog" }.anchor)
        // 长椅在广场底行；树格是镇内草地且树哈希命中；路灯格沿道路行两侧
        for (bench in benchCells(town)) assertEquals(town.openArea.y + town.openArea.height - 1, bench.y)
        for (tree in treeCells(town, rules)) assertTrue(isAmbientMeadow(town, tree.x, tree.y), "$tree")
        assertTrue(treeCells(town, rules).isNotEmpty())
        assertTrue(lampCells(town, rules).isNotEmpty())
        assertEquals(lampCells(town, rules).map { "${it.x},${it.y}" }.toSet().size, lampCells(town, rules).size)
        for (lamp in lampCells(town, rules)) assertTrue(town.corridorRows.any { row -> Math.abs(lamp.y - row.y) == 1 && lamp.x in row.xFrom..row.xTo }, "$lamp")
    }

    @Test
    fun speciesCycleSwapSwapsTheBlockCreatures() {
        val (_, swapped) = creaturesOf("ambient-actors", mutated("ambient-spawn", "blockSpeciesCycle", "butterfly,dog"))
        assertEquals(listOf("ambient-block-0-butterfly", "ambient-block-1-dog", "ambient-plaza-bird", "ambient-plaza-cat"), swapped.map { it.id })
    }

    @Test
    fun withoutPreviousOrVillagersCreaturesSitAtTheirAnchors() {
        val (town, creatures) = creaturesOf("ambient-actors")
        val settled = stepAmbient(rules, town, creatures, null, -1, 0, emptyList())
        assertEquals(creatures.map { it.id }, settled.map { it.id })
        for ((index, creature) in creatures.withIndex()) {
            assertEquals(SceneAmbient(creature.id, creature.species, creature.anchor, "down", moving = false), settled[index])
        }
    }

    @Test
    fun patrolStepsEveryStepIntervalByHashAndStaysOtherwise() {
        val (town, creatures) = creaturesOf("ambient-actors")
        val dog = creatures.first { it.id == "ambient-block-0-dog" }
        val decor = ambientDecor(town, rules)
        val previous = listOf(SceneAmbient(dog.id, dog.species, dog.anchor, "down", moving = false))
        fun expectedStep(stepIndex: Int, rulesOverride: AmbientRules, tick: Int): SceneAmbient {
            val hash = fnv1a32(if (rulesOverride.hashIdFirst) "${dog.id}${rulesOverride.hashSeparator}$stepIndex" else "$stepIndex${rulesOverride.hashSeparator}${dog.id}")
            val dir = rulesOverride.directionOrder[(hash % rulesOverride.directionOrder.size).toInt()]
            val delta = when (dir) {
                "up" -> Cell(0, -1)
                "right" -> Cell(1, 0)
                "down" -> Cell(0, 1)
                else -> Cell(-1, 0)
            }
            val next = Cell(dog.anchor.x + delta.x, dog.anchor.y + delta.y)
            val legal = isAmbientCellAllowed(town, rulesOverride, dog, next, decor)
            return if (legal) SceneAmbient(dog.id, dog.species, next, dir, moving = true) else SceneAmbient(dog.id, dog.species, dog.anchor, "down", moving = false)
        }
        // tick 20 是第一个步进时刻（步序号 1）
        assertEquals(expectedStep(1, rules, 20), stepAmbient(rules, town, listOf(dog), previous, 19, 20, emptyList())[0])
        // 非步进时刻留在原格
        assertEquals(SceneAmbient(dog.id, dog.species, dog.anchor, "down", moving = false), stepAmbient(rules, town, listOf(dog), previous, 19, 21, emptyList())[0])
        // 不动的猫与鸟即使在步进时刻也不动
        val cat = creatures.first { it.id == "ambient-plaza-cat" }
        assertEquals(SceneAmbient(cat.id, cat.species, cat.anchor, "down", moving = false), stepAmbient(rules, town, listOf(cat), listOf(SceneAmbient(cat.id, cat.species, cat.anchor, "down", false)), 19, 20, emptyList())[0])
        // 敏感性：步长 20 改 21 后 tick 20 不再是步进时刻
        assertEquals(SceneAmbient(dog.id, dog.species, dog.anchor, "down", moving = false), stepAmbient(mutated("ambient-behavior", "stepIntervalTicks", 21), town, listOf(dog), previous, 19, 20, emptyList())[0])
        // 敏感性：分隔符或方向表改变后，同一个步序号落到另一个方向
        val atSeparator = mutated("ambient-behavior", "hashInput", "ambientId@stepIndex")
        val reordered = mutated("ambient-behavior", "directionOrder", "down,up,left,right")
        assertTrue((0 until 64).any { expectedStep(it, rules, it * 20) != expectedStep(it, atSeparator, it * 20) })
        assertTrue((0 until 64).any { expectedStep(it, rules, it * 20) != expectedStep(it, reordered, it * 20) })
    }

    @Test
    fun creatureYieldsWhenAVillagerStandsOnItsCell() {
        val (town, creatures) = creaturesOf("ambient-actors")
        val dog = creatures.first { it.id == "ambient-block-0-dog" }
        val previous = listOf(SceneAmbient(dog.id, dog.species, dog.anchor, "down", moving = false))
        // 没有上一拍但有村民站在锚点：与过期格同一路径，立即让位到 relocateOrder 里的第一个合法相邻格
        val yielding = stepAmbient(rules, town, listOf(dog), null, 0, 0, listOf(dog.anchor))[0]
        assertTrue(yielding.moving)
        assertTrue(yielding.cell != null && manhattan(yielding.cell, dog.anchor) == 1, "$yielding")
        // 让位去的相邻格必须是该生物的允许格，且不在村民脚下
        assertTrue(isAmbientCellAllowed(town, rules, dog, yielding.cell!!, ambientDecor(town, rules)), "$yielding")
        assertTrue(yielding.cell != dog.anchor)
        // 同 tick 重建（上一场景 tick 不小于本 tick）：原样沿用上一拍
        val earlier = SceneAmbient(dog.id, dog.species, dog.anchor, "left", moving = true)
        assertEquals(earlier, stepAmbient(rules, town, listOf(dog), listOf(earlier), 5, 5, emptyList())[0])
        // 过期格：上一拍的格既不是允许格也不等于锚点 → 回到锚点
        val stale = SceneAmbient(dog.id, dog.species, Cell(0, 0), "up", moving = true)
        assertEquals(SceneAmbient(dog.id, dog.species, dog.anchor, "down", moving = false), stepAmbient(rules, town, listOf(dog), listOf(stale), 1, 2, emptyList())[0])
        // 上一拍 cell 为 null：锚点没被占就回到锚点
        val vanished = SceneAmbient(dog.id, dog.species, null, "up", moving = false)
        assertEquals(SceneAmbient(dog.id, dog.species, dog.anchor, "up", moving = false), stepAmbient(rules, town, listOf(dog), listOf(vanished), 1, 2, emptyList())[0])
        assertNull(stepAmbient(rules, town, listOf(dog), listOf(vanished), 1, 2, listOf(dog.anchor))[0].cell)
    }

    @Test
    fun plazaCreaturesWithoutBlocksDeriveFromThePlaza() {
        val four = layoutTown(PixelLayoutRules(), "open-floor", listOf("open-floor"), emptyList(), "open-floor", 4)
        val creatures = deriveAmbient(rules, four, emptyList())
        assertEquals(listOf("ambient-plaza-bird", "ambient-plaza-cat"), creatures.map { it.id })
        // 猫在第一张长椅右侧一格（在广场内才是合法格）；没有树时鸟退回广场中心
        assertEquals(Cell(1, 10), benchCells(four)[0])
        assertEquals(Cell(2, 10), creatures.first { it.id == "ambient-plaza-cat" }.anchor)
        assertEquals(plazaCentre(four), creatures.first { it.id == "ambient-plaza-bird" }.anchor)
        assertTrue(treeCells(four, rules).isEmpty())
        assertNull(blockAnchor(four, 0))
        assertNull(butterflyAnchor(four, null))
    }
}

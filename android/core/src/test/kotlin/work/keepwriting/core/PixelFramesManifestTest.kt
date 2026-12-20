package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

/**
 * 帧清单扩展解析（android-pixel-scene-alive）：三向布局与镜像右帧、姿态帧按朝向选取、状态动画与状态图标、
 * 部件解析、缺键降级。
 */
class PixelFramesManifestTest {
    private fun repoRoot(): File {
        var dir = File(System.getProperty("user.dir")).absoluteFile
        while (dir.parentFile != null) {
            if (File(dir, "assets/pixel/generated/frames.json").exists()) return dir
            dir = dir.parentFile
        }
        error("无法定位仓库根目录 assets/pixel/generated/frames.json")
    }

    private fun manifest(): PixelFramesManifest =
        PixelFramesManifest.parse(File(repoRoot(), "assets/pixel/generated/frames.json").readText())

    @Test
    fun threeDirectionsAreParsedAndRightReusesTheLeftFramesMirrored() {
        val manifest = manifest()
        assertEquals(setOf("down", "up", "left"), manifest.characterSlots.keys)
        assertEquals(manifest.characterDownSlots, manifest.characterSlots["down"])
        assertEquals(11, manifest.characterSlots.getValue("left").size)
        assertEquals(32, manifest.characterFrames.size)
        // 朝右：帧清单登记的是 dir=right、用 left 布局并水平镜像的帧
        val right = manifest.framesFor("walk", "right")
        assertEquals(4, right.size)
        assertTrue(right.all { it.layout == "left" && it.flip && it.resolvedDir == "left" })
        val left = manifest.framesFor("walk", "left")
        assertEquals(4, left.size)
        assertTrue(left.all { it.layout == "left" && !it.flip })
        // 同一朝向不混入镜像帧
        assertTrue(left.none { it.dir == "right" })
        assertTrue(right.none { it.dir == "left" })
        assertTrue(manifest.slotsFor("right").isEmpty())
    }

    @Test
    fun frameSelectionFollowsManifestOrderAndFallsBackPerFacing() {
        val manifest = manifest()
        assertEquals("walk-down-0", manifest.firstFrame("walk", "down")?.id)
        assertEquals("walk-left-3", manifest.selectFrame("walk", "left", 3)?.id)
        assertEquals("walk-down-0", manifest.selectFrame("walk", "down", -4)?.id)
        assertEquals("walk-right-2", manifest.selectFrame("walk", "right", 6)?.id)
        assertEquals("work-0", manifest.firstFrame("work", "down")?.id)
        // 待机与工作只有朝下的帧：别的朝向找不到
        assertEquals(2, manifest.frameCountOf("idle", "down"))
        assertEquals(0, manifest.frameCountOf("idle", "left"))
        assertEquals(0, manifest.frameCountOf("work", "up"))
        assertNull(manifest.selectFrame("idle", "left", 0))
        // 举手四个方向都有
        assertEquals(2, manifest.frameCountOf("raise", "up"))
        assertEquals(2, manifest.frameCountOf("raise", "right"))
        assertTrue(manifest.framesFor("raise", "right").all { it.flip })
        // 动画相位取模后的帧序号随时钟轮播，减少动态效果恒为首帧
        assertEquals(listOf(0, 1, 2, 3, 0), (0..4).map { PixelAnimation.frameIndexFor(it, manifest.frameCountOf("walk", "down")) })
        assertEquals(0, PixelAnimation.frameIndexFor(7, manifest.frameCountOf("walk", "down"), staticFrames = true))
    }

    @Test
    fun stateAnimsAndStatusIconsComeFromTheManifest() {
        val manifest = manifest()
        assertEquals("raise", manifest.animFor("waiting"))
        assertEquals("work", manifest.animFor("working"))
        assertEquals("idle", manifest.animFor("idle"))
        assertEquals("idle", manifest.animFor("paused"))
        assertEquals("error", manifest.animFor("error"))
        assertEquals("idle", manifest.animFor("offline"))
        assertEquals("done", manifest.animFor("done"))
        assertEquals("idle", manifest.animFor("unknown-state"))
        for (state in PixelActorStatus.values()) {
            assertEquals("icon.${state.name.lowercase()}", manifest.statusIconKey(state.name.lowercase()))
        }
        assertEquals(7, manifest.statusIcons.size)
        // 没登记的状态沿用既有的 icon.<状态> 约定
        assertEquals("icon.unregistered", manifest.statusIconKey("unregistered"))
    }

    @Test
    fun framesCarryBobDeltasAndPartsResolvePerFacing() {
        val manifest = manifest()
        val step = manifest.framesFor("walk", "down").first { it.index == 1 }
        assertEquals(-1, step.bob)
        assertEquals(PixelFrameDelta(dx = 0, dy = -1), step.deltas["legFront"])
        assertEquals(null, step.deltas["armBack"])
        assertEquals(PixelFrameDelta(dx = 0, dy = -2), manifest.framesFor("walk", "down").first { it.index == 0 }.deltas["legFront"])
        assertEquals(PixelFrameDelta(dx = 2, dy = 0), manifest.framesFor("walk", "left").first { it.index == 2 }.deltas["legBack"])
        val slots = manifest.characterSlots.getValue("down")
        val bySlot = slots.associateBy { it.slot }
        assertEquals("part.head.left", manifest.resolvePart(bySlot.getValue("head"), "left", "narrow", "a", "default"))
        assertEquals("part.torso.down.wide", manifest.resolvePart(bySlot.getValue("torso"), "down", "wide", "a", "main"))
        assertEquals("part.hair.up.c", manifest.resolvePart(bySlot.getValue("hair"), "up", "narrow", "c", "default"))
        // 服装 / 道具要求不满足的槽位不画
        assertEquals("part.main.down", manifest.resolvePart(bySlot.getValue("main"), "down", "narrow", "a", "main"))
        assertNull(manifest.resolvePart(bySlot.getValue("main"), "down", "narrow", "a", "default"))
        assertEquals("part.vest.down", manifest.resolvePart(bySlot.getValue("vest"), "down", "narrow", "a", "vest"))
        assertNull(manifest.resolvePart(bySlot.getValue("vest"), "down", "narrow", "a", "main"))
        assertNull(manifest.resolvePart(bySlot.getValue("prop"), "down", "narrow", "a", "default"))
        // 既有四参入口不变：down 布局按给定朝向替换占位符
        val legacy = manifest.resolveCharacterParts(dir = "down", body = "narrow", hair = "a")
        assertTrue(legacy.any { it.first == "part.torso.down.narrow" })
        assertTrue(legacy.none { it.first.startsWith("part.prop") || it.first.startsWith("part.main") || it.first.startsWith("part.vest") })
    }

    @Test
    fun missingKeysDegradeWithoutThrowing() {
        val bare = PixelFramesManifest.parse("""{"canvas":{"width":1,"height":1},"palette":[],"images":{}}""")
        assertTrue(bare.characterDownSlots.isEmpty())
        assertTrue(bare.characterSlots.isEmpty())
        assertTrue(bare.characterFrames.isEmpty())
        assertTrue(bare.stateAnims.isEmpty())
        assertTrue(bare.statusIcons.isEmpty())
        assertEquals("idle", bare.animFor("working"))
        assertEquals("icon.working", bare.statusIconKey("working"))
        assertEquals(0, bare.frameCountOf("walk", "down"))
        assertNull(bare.selectFrame("walk", "down", 0))
        assertNull(bare.firstFrame("idle", "down"))
        assertEquals(32, bare.characterFrameWidth)
        // 姿态帧缺 id / anim / dir / layout 任一字段即跳过，其余照常
        val partial = PixelFramesManifest.parse(
            """
            {"canvas":{"width":1,"height":1},"palette":[],
             "character":{"frame":{"width":32,"height":48,"anchor":{"x":16,"y":47}},
               "layouts":{"down":[{"slot":"head","part":"part.head.{dir}","dx":9,"dy":4}]},
               "frames":[{"id":"a","anim":"idle","dir":"down","layout":"down"},
                         {"id":"b","anim":"idle","layout":"down"},
                         {"anim":"idle","dir":"down","layout":"down","id":"c"}],
               "derivation":{"stateAnims":{"working":"work"}}},
             "statusIcons":[{"state":"working","image":"icon.working"},{"state":"x"}]}
            """.trimIndent()
        )
        assertEquals(listOf("a", "c"), partial.characterFrames.map { it.id })
        assertEquals("work", partial.animFor("working"))
        assertEquals("icon.working", partial.statusIconKey("working"))
        assertEquals("icon.x", partial.statusIconKey("x"))
        assertEquals("part.head.down", partial.resolvePart(partial.characterSlots.getValue("down")[0], "down", "narrow", "a", "default"))
    }
}

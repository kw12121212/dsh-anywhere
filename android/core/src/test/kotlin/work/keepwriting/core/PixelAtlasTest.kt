package work.keepwriting.core

import java.security.MessageDigest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.atlasBin
import work.keepwriting.core.PixelSceneTestkit.framesWith
import work.keepwriting.core.PixelSceneTestkit.loadAtlas

/** 像素图集直读（对齐 Electron src/main/scene/atlas.test.ts）：帧清单登记了实现没支持的取值时解析拒绝。 */
class PixelAtlasTest {
    private val atlas: Atlas = loadAtlas()

    private fun rejectsWith(fragment: String, mutate: (MutableMap<String, Any?>) -> Unit) {
        val error = assertThrows(AtlasError::class.java, { parseAtlas(framesWith(mutate), atlasBin()) }, fragment)
        assertTrue(error.message?.contains(fragment) == true, "应点名 $fragment，实际：${error.message}")
    }

    @Suppress("UNCHECKED_CAST")
    private fun character(copy: MutableMap<String, Any?>): MutableMap<String, Any?> = copy["character"] as MutableMap<String, Any?>

    @Suppress("UNCHECKED_CAST")
    private fun derivation(copy: MutableMap<String, Any?>): MutableMap<String, Any?> = character(copy)["derivation"] as MutableMap<String, Any?>

    @Test
    fun canvasAndCharacterFrameSizesMatchTheCommittedAtlas() {
        val bin = atlasBin()
        assertEquals(bin.size, atlas.canvasWidth * atlas.canvasHeight)
        assertEquals(32, atlas.characterFrame.width)
        assertEquals(48, atlas.characterFrame.height)
        assertEquals(PixelGridPoint(16, 47), atlas.characterFrame.anchor)
        assertEquals(atlas.canvasWidth * atlas.canvasHeight, atlas.bitmap.size)
    }

    @Test
    fun atlasBinChecksumMatchesTheManifest() {
        @Suppress("UNCHECKED_CAST")
        val manifest = PixelSceneTestkit.readJson("assets/pixel/generated/frames.json") as Json.Value.Object
        val checksums = manifest.members["checksums"] as Json.Value.Object
        val digest = MessageDigest.getInstance("SHA-256").digest(atlasBin()).joinToString("") { "%02x".format(it) }
        assertEquals((checksums.members["atlas.bin"] as Json.Value.StringValue).value, "sha256:$digest")
    }

    @Test
    fun poseFrameIdsAreDistinctAndReferenceRegisteredLayouts() {
        val ids = atlas.frames.map { it.id }
        assertTrue(ids.isNotEmpty())
        assertEquals(ids.size, ids.toSet().size)
        for (frame in atlas.frames) assertTrue(frame.layout in atlas.layouts, frame.id)
        // 整体起伏可为负（上浮）：清单里确有负值的 bob
        assertTrue(atlas.frames.any { it.bob < 0 })
    }

    @Test
    fun tilesReferenceSixteenBySixteenImages() {
        assertTrue(atlas.tiles.isNotEmpty())
        for (tile in atlas.tiles) {
            val image = atlas.images[tile.image]
            assertTrue(image != null, tile.id)
            assertEquals(16, image!!.width, tile.id)
            assertEquals(16, image.height, tile.id)
        }
    }

    @Test
    fun statusIconsCoverTheSevenStatesWithRegisteredColorSlots() {
        val states = atlas.statusIcons.map { it.state }
        assertEquals(BOT_STATUSES.toSet(), states.toSet())
        assertEquals(7, states.size)
        for (state in BOT_STATUSES) {
            val icon = statusIcon(atlas, state)
                ?: error("帧清单没有登记状态 $state 的图标")
            assertTrue(atlas.paletteByName.containsKey(icon.colorSlot), state)
            assertTrue(icon.image in atlas.images, state)
        }
        assertNull(statusIcon(atlas, "not-a-state"))
    }

    @Test
    fun everyStateMapsToAnAnimThatHasPoseFrames() {
        for (state in BOT_STATUSES) {
            val anim = animForStatus(atlas, state) ?: error("stateAnims 没有登记 $state")
            assertTrue(atlas.frames.any { it.anim == anim }, state)
        }
        assertNull(animForStatus(atlas, "not-a-state"))
    }

    @Test
    fun paletteIsContiguousWithDistinctNamesAndImagesStayInsideTheBitmap() {
        assertEquals("transparent", atlas.palette[0].name)
        atlas.palette.forEachIndexed { position, entry -> assertEquals(position, entry.index) }
        assertEquals(atlas.palette.size, atlas.palette.map { it.name }.toSet().size)
        for (image in atlas.images.values) {
            assertTrue(image.offset + image.width * image.height <= atlas.bitmap.size, image.id)
            for (row in 0 until image.height) {
                for (col in 0 until image.width) {
                    val index = atlas.bitmap[image.offset + row * atlas.canvasWidth + col].toInt() and 0xFF
                    assertTrue(index < atlas.palette.size, "${image.id} 的调色板下标越界：$index")
                }
            }
        }
        assertEquals(Rgba(0, 0, 0, 0), atlas.palette[0].rgba)
    }

    @Test
    fun rampsAndAvatarRuleAreRegistered() {
        assertEquals(AvatarRule(seedFrom = "local.avatarSeed", outfit = "main", prop = null), atlas.derivation.avatar)
        assertEquals(setOf("skin.base", "skin.shade", "main.base", "main.shade", "main.light"), atlas.ramps.reservedSlots.keys)
        for (slot in atlas.ramps.reservedSlots.values) assertTrue(slot in 0 until atlas.palette.size, "$slot")
        assertTrue(atlas.ramps.mainColorRamps.containsKey(atlas.ramps.defaultMainColor))
        assertEquals(4, atlas.ambient.map { it.id }.toSet().size)
        for (sprite in atlas.ambient) {
            assertEquals(2, sprite.frames.size, sprite.id)
            for (frame in sprite.frames) assertTrue(frame in atlas.images, frame)
        }
    }

    @Test
    fun byteCountMismatchIsRejected() {
        val bin = atlasBin()
        val error = assertThrows(AtlasError::class.java) {
            parseAtlas(PixelSceneTestkit.readJson("assets/pixel/generated/frames.json"), bin.copyOfRange(1, bin.size))
        }
        assertTrue(error.message?.contains("应为") == true, error.message)
    }

    @Test
    fun unsupportedDerivationValuesAreRejected() {
        rejectsWith("fnv1a32") { copy -> derivation(copy)["hash"] = mapOf("algorithm" to "fnv1a64", "encoding" to "utf8", "offsetUnit" to "bit") }
        @Suppress("UNCHECKED_CAST")
        rejectsWith("modulo") { copy ->
            val dimensions = derivation(copy)["dimensions"] as MutableMap<String, Any?>
            val hair = dimensions["hair"] as MutableMap<String, Any?>
            hair["reduce"] = "identity"
        }
        rejectsWith("id-equals") { copy -> derivation(copy)["mainBot"] = mapOf("from" to "state.mainBotIds", "match" to "prefix", "outfit" to "main", "prop" to "book") }
        rejectsWith("local.avatarSeed") { copy ->
            @Suppress("UNCHECKED_CAST")
            (derivation(copy)["avatar"] as MutableMap<String, Any?>)["seedFrom"] = "state.mainBotIds"
        }
        rejectsWith("avatar.outfit") { copy ->
            @Suppress("UNCHECKED_CAST")
            (derivation(copy)["avatar"] as MutableMap<String, Any?>)["outfit"] = "cape"
        }
        rejectsWith("avatar.prop") { copy ->
            @Suppress("UNCHECKED_CAST")
            (derivation(copy)["avatar"] as MutableMap<String, Any?>)["prop"] = "sword"
        }
    }

    @Test
    fun slotPartTemplatesMustResolveToRegisteredImages() {
        @Suppress("UNCHECKED_CAST")
        rejectsWith("part.leg-unknown") { copy ->
            val layouts = character(copy)["layouts"] as MutableMap<String, Any?>
            (layouts["down"] as MutableList<MutableMap<String, Any?>>)[0]["part"] = "part.leg-unknown.{dir}"
        }
        @Suppress("UNCHECKED_CAST")
        rejectsWith("{side}") { copy ->
            val layouts = character(copy)["layouts"] as MutableMap<String, Any?>
            (layouts["down"] as MutableList<MutableMap<String, Any?>>)[0]["part"] = "part.leg.{side}"
        }
    }

    @Test
    fun danglingReferencesAreRejected() {
        rejectsWith("dance") { copy ->
            @Suppress("UNCHECKED_CAST")
            (derivation(copy)["stateAnims"] as MutableMap<String, Any?>)["done"] = "dance"
        }
        rejectsWith("重复") { copy ->
            @Suppress("UNCHECKED_CAST")
            val frames = character(copy)["frames"] as MutableList<MutableMap<String, Any?>>
            frames[1]["id"] = frames[0]["id"]
        }
        rejectsWith("超出原始位图范围") { copy ->
            @Suppress("UNCHECKED_CAST")
            val images = copy["images"] as MutableMap<String, Any?>
            (images["tile.floor"] as MutableMap<String, Any?>)["offset"] = atlasBin().size
        }
        rejectsWith("status.unknown") { copy ->
            @Suppress("UNCHECKED_CAST")
            val icons = copy["statusIcons"] as MutableList<MutableMap<String, Any?>>
            icons[0]["colorSlot"] = "status.unknown"
        }
        // 根对象不是对象
        val rootError = assertThrows(AtlasError::class.java) { parseAtlas(Json.Value.Array(emptyList()), atlasBin()) }
        assertTrue(rootError.message?.contains("根对象") == true, rootError.message)
    }

    @Test
    fun missingFieldsAreRejectedByName() {
        rejectsWith("character.derivation") { copy -> character(copy).remove("derivation") }
        rejectsWith("ramps") { copy -> copy.remove("ramps") }
        rejectsWith("palette[0].rgba") { copy ->
            @Suppress("UNCHECKED_CAST")
            ((copy["palette"] as MutableList<MutableMap<String, Any?>>)[0])["rgba"] = listOf(1, 2, 3)
        }
        rejectsWith("palette[2] 的 index") { copy ->
            @Suppress("UNCHECKED_CAST")
            ((copy["palette"] as MutableList<MutableMap<String, Any?>>)[2])["index"] = 5
        }
        rejectsWith("images.tile.floor.anchor") { copy ->
            @Suppress("UNCHECKED_CAST")
            (copy["images"] as MutableMap<String, Any?>).let { (it["tile.floor"] as MutableMap<String, Any?>).remove("anchor") }
        }
        // 缺失与显式 null 的区别：prop.fallback 允许显式 null，缺失则报错
        rejectsWith("character.derivation.prop.fallback") { copy ->
            @Suppress("UNCHECKED_CAST")
            (derivation(copy)["prop"] as MutableMap<String, Any?>).remove("fallback")
        }
    }

    // ---------- 取帧与像素读取（对齐 Electron atlas.ts / draw-floor.ts） ----------

    @Test
    fun imageIndicesAreReadWithTheCanvasStride() {
        val bin = atlasBin()
        for (image in atlas.images.values) {
            val indices = readImageIndices(atlas, image)
            assertEquals(image.width * image.height, indices.size, image.id)
            for (row in 0 until image.height) {
                for (col in 0 until image.width) {
                    assertEquals(bin[image.offset + row * atlas.canvasWidth + col].toInt(), indices[row * image.width + col].toInt(), "${image.id} ($col,$row)")
                }
            }
            // 越界读作透明
            assertEquals(0, indexAt(atlas, image, -1, 0), image.id)
            assertEquals(0, indexAt(atlas, image, image.width, 0), image.id)
            assertEquals(0, indexAt(atlas, image, 0, image.height), image.id)
        }
        assertEquals(atlas.palette[1].rgba, resolveRgba(atlas, 1))
        assertEquals(Rgba(0, 0, 0, 0), resolveRgba(atlas, atlas.palette.size))
        assertEquals(Rgba(0, 0, 0, 0), resolveRgba(atlas, -1))
    }

    @Test
    fun framesAreSelectedByFacingWithTheResolvedDirectionFallback() {
        // walk 16 帧按 index 升序：朝下、上、左各 4 帧，朝右的 4 帧 dir 为 right、resolvedDir 为 left（翻转帧）
        val walk = framesOfAnim(atlas, "walk")
        assertEquals(16, walk.size)
        assertEquals(walk.map { it.index }, walk.map { it.index }.sorted())
        assertEquals(4, frameCountOf(atlas, "walk", "left"))
        assertEquals(4, frameCountOf(atlas, "walk", "right"))
        assertTrue(framesForFacing(atlas, "walk", "right").all { it.dir == "right" && it.resolvedDir == "left" })
        // 待机只有朝下的帧：朝左、右、上都没有，由调用方回退到朝下的待机首帧
        assertEquals(0, frameCountOf(atlas, "idle", "up"))
        // 首帧是 index 最小的那一帧（单帧动作 error / done 恒定）
        assertEquals(0, firstFrame(atlas, "idle", "down")?.index)
        assertEquals("idle", firstFrame(atlas, "idle", "down")?.anim)
        assertEquals(1, frameCountOf(atlas, "done", "down"))
        assertEquals(null, firstFrame(atlas, "work", "left"))
        // 帧序号对帧数取模，负数取绝对值
        val left = framesForFacing(atlas, "walk", "left")
        assertEquals(left[1], selectFrame(atlas, "walk", "left", 5))
        assertEquals(left[3], selectFrame(atlas, "walk", "left", -3))
        assertEquals(left[0], firstFrame(atlas, "walk", "left"))
        assertEquals(null, selectFrame(atlas, "work", "up", 0))
    }

    @Test
    fun slotsResolvePartsFromTheAppearance() {
        val slots = atlas.layouts.getValue("down").associateBy { it.slot }
        val hair = atlas.derivation.dimensions.getValue("hair").variants.first()
        val body = atlas.derivation.dimensions.getValue("body").variants.first()
        val main = PixelAppearance(hair = hair, skin = "light", body = body, outfit = "main", prop = "book")
        assertEquals("part.hair.down.$hair", resolvePart(slots.getValue("hair"), "down", main))
        assertEquals("part.torso.down.$body", resolvePart(slots.getValue("torso"), "down", main))
        assertEquals("part.leg.left", resolvePart(slots.getValue("legBack"), "left", main))
        // 需要道具而外观没有道具的槽位不画
        assertEquals("part.prop.book", resolvePart(slots.getValue("prop"), "down", main))
        assertEquals(null, resolvePart(slots.getValue("prop"), "down", main.copy(prop = null)))
        // 要求服装为某个变体：不是该变体的槽位不画
        assertEquals("part.main.down", resolvePart(slots.getValue("main"), "down", main))
        assertEquals(null, resolvePart(slots.getValue("main"), "down", main.copy(outfit = "vest")))
        assertEquals("part.vest.down", resolvePart(slots.getValue("vest"), "down", main.copy(outfit = "vest")))
        assertEquals("part.hat.down", resolvePart(slots.getValue("hat"), "down", main.copy(outfit = "hat")))
        assertEquals(null, resolvePart(slots.getValue("hat"), "down", main))
        // 占位符没有全部解析完（外观取值本身带花括号）时不画
        assertEquals(null, resolvePart(slots.getValue("hair"), "down", main.copy(hair = "{x}")))
    }

    @Test
    fun tilesResolveToRegisteredImages() {
        assertTrue(atlas.tiles.isNotEmpty())
        for (tile in atlas.tiles) {
            val image = tileImage(atlas, tile.id) ?: error("瓦片 ${tile.id} 应有图像")
            assertEquals(atlas.images.getValue(tile.image), image, tile.id)
            assertEquals(16, image.width, tile.id)
            assertEquals(16, image.height, tile.id)
        }
        assertEquals(null, tileImage(atlas, "tile.nope"))
    }
}

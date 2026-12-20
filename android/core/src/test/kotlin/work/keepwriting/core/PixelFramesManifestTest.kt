package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * 帧清单的画面层摘要（frames.json 的 canvas / palette / images）：app 用它把 atlas.bin 的调色板下标位图解成 ImageBitmap
 * 并画瓦片与家具。姿态帧、槽位、外观派生与状态图标的取用走核心图集，断言在 PixelAtlasTest。
 */
class PixelFramesManifestTest {
    private fun manifest(): PixelFramesManifest =
        PixelFramesManifest.parse(PixelSceneTestkit.readText("assets/pixel/generated/frames.json"))

    @Test
    fun canvasAndPaletteMatchTheCoreAtlasWithAlphaInTheHighByte() {
        val manifest = manifest()
        val atlas = PixelSceneTestkit.loadAtlas()
        assertEquals(atlas.canvasWidth, manifest.width)
        assertEquals(atlas.canvasHeight, manifest.height)
        assertEquals(atlas.palette.size, manifest.paletteArgb.size)
        for (entry in atlas.palette) {
            val argb = (entry.rgba.a shl 24) or (entry.rgba.r shl 16) or (entry.rgba.g shl 8) or entry.rgba.b
            assertEquals(argb, manifest.paletteArgb[entry.index], entry.name)
        }
    }

    @Test
    fun imagesResolveToTheSameRectsAsTheCoreAtlas() {
        val manifest = manifest()
        val atlas = PixelSceneTestkit.loadAtlas()
        assertEquals(atlas.images.keys, manifest.frames.keys)
        for ((id, image) in atlas.images) {
            assertEquals(PixelFrameRect(image.x, image.y, image.width, image.height), manifest.frames[id], id)
        }
        // app 画瓦片与七种家具用到的图像键都登记在清单里
        for (key in listOf(
            "tile.floor", "tile.wall", "tile.door", "tile.corridor",
            "tile.desk", "tile.monitor", "tile.whiteboard", "tile.plant", "tile.sofa", "tile.sticky-wall", "tile.goal-bar"
        )) {
            assertNotNull(manifest.frames[key], key)
        }
    }

    @Test
    fun missingCanvasIsRejectedAndIncompleteEntriesDegradeToMissing() {
        assertThrows(IllegalArgumentException::class.java) { PixelFramesManifest.parse("{}") }
        assertThrows(IllegalArgumentException::class.java) { PixelFramesManifest.parse("[]") }
        val bare = PixelFramesManifest.parse("""{"canvas":{"width":1,"height":1},"palette":[],"images":{}}""")
        assertEquals(1, bare.width)
        assertEquals(1, bare.height)
        assertEquals(1, bare.paletteArgb.size)
        assertTrue(bare.frames.isEmpty())
        // palette 与 images 里个别条目残缺按缺失处理，不影响其它条目；数组按最大下标补齐，空档与残缺条目的下标保持透明（0）
        val partial = PixelFramesManifest.parse(
            """{"canvas":{"width":4,"height":4},"palette":[{"index":0,"rgba":[0,0,0,0]},{"index":3,"rgba":[1,2,3,255]},{"index":9}],"images":{""" +
                """"a":{"x":0,"y":1,"w":2,"h":3},"bad":{"x":0},"c":{"x":1,"y":2,"width":1,"height":1}}}"""
        )
        assertEquals(listOf("a", "c"), partial.frames.keys.toList())
        assertEquals(PixelFrameRect(0, 1, 2, 3), partial.frames["a"])
        assertEquals(PixelFrameRect(1, 2, 1, 1), partial.frames["c"])
        assertEquals(10, partial.paletteArgb.size)
        assertEquals(0, partial.paletteArgb[0])
        assertEquals(0, partial.paletteArgb[9])
        assertEquals((255 shl 24) or (1 shl 16) or (2 shl 8) or 3, partial.paletteArgb[3])
    }
}

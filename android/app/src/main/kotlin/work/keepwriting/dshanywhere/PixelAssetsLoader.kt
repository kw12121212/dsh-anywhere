package work.keepwriting.dshanywhere

import android.content.res.AssetManager
import work.keepwriting.core.PixelFramesManifest
import work.keepwriting.core.Atlas
import work.keepwriting.core.Json
import work.keepwriting.core.parseAtlas

data class PixelAssetsBundle(
    val atlasBytes: ByteArray,
    val manifest: PixelFramesManifest,
    val sceneSpecJson: String,
    /** 核心图集：直读 atlas.bin 的调色板下标与 frames.json 的帧登记，是场景外观派生与小人渲染取帧的单源。 */
    val atlas: Atlas,
    /** 小镇项目表 town-projects.json 的原文（android-pixel-farm-growth t5）；文件缺失或读取失败为 null，不阻断其余资产。 */
    val townProjectsJson: String? = null
)

object PixelAssetsLoader {
    fun load(assets: AssetManager): PixelAssetsBundle {
        val atlasBytes = assets.open("pixel/atlas.bin").use { it.readBytes() }
        val framesText = assets.open("pixel/frames.json").use { it.bufferedReader().readText() }
        val sceneSpecText = assets.open("pixel/scene-spec.json").use { it.bufferedReader().readText() }
        val townProjectsText = runCatching { assets.open("pixel/town-projects.json").use { it.bufferedReader().readText() } }.getOrNull()
        val manifest = PixelFramesManifest.parse(framesText)
        val atlas = parseAtlas(Json.parse(framesText), atlasBytes)
        return PixelAssetsBundle(atlasBytes = atlasBytes, manifest = manifest, sceneSpecJson = sceneSpecText, atlas = atlas, townProjectsJson = townProjectsText)
    }
}

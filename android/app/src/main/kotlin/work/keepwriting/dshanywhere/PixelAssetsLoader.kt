package work.keepwriting.dshanywhere

import android.content.res.AssetManager
import work.keepwriting.core.PixelFramesManifest

data class PixelAssetsBundle(
    val atlasBytes: ByteArray,
    val manifest: PixelFramesManifest,
    val sceneSpecJson: String
)

object PixelAssetsLoader {
    fun load(assets: AssetManager): PixelAssetsBundle {
        val atlasBytes = assets.open("pixel/atlas.bin").use { it.readBytes() }
        val framesText = assets.open("pixel/frames.json").use { it.bufferedReader().readText() }
        val sceneSpecText = assets.open("pixel/scene-spec.json").use { it.bufferedReader().readText() }
        val manifest = PixelFramesManifest.parse(framesText)
        return PixelAssetsBundle(atlasBytes = atlasBytes, manifest = manifest, sceneSpecJson = sceneSpecText)
    }
}

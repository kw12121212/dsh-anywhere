package work.keepwriting.dshanywhere

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import work.keepwriting.core.DsbotApi
import work.keepwriting.core.GroupManage
import work.keepwriting.core.Json

/**
 * 头像引用解析（dsbot043-presets-room-avatar）：0.4.3 手机 state 把 bots/rooms 的 avatar.image 换成
 * imageRef（内容寻址 ref），照片经 avatar {botId|roomId}（READS 白名单）取回 {ref, image}；
 * 这里按 ref 做进程内缓存并去重在途请求。在途期间到达的后续订阅者登记为监听者，
 * 请求完成时一并回调（否则该组合的 LaunchedEffect 不会再触发，头像永远不出现）。图片内容只经 API 传输，不写日志。
 */
object AvatarRefCache {
    private val cache = mutableMapOf<String, String>() // ref -> data URL
    private val inFlight = mutableSetOf<String>()
    private val listeners = mutableMapOf<String, MutableList<(String?) -> Unit>>()

    /** 已缓存的 data URL（无则 null）。 */
    fun cached(ref: String?): String? = ref?.let { cache[it] }

    /** 取引用对应的 data URL：命中缓存直接回调；在途或未发起时登记监听，由发起方完成时统一回调（失败回调 null）。
     *  无 api（页面未接管理端点）不登记监听，直接按未解析回调，避免永不触发的悬挂闭包。 */
    fun resolve(ref: String, botId: String?, roomId: String?, api: ManageApi?, onReady: (String?) -> Unit) {
        cache[ref]?.let { onReady(it); return }
        if (api == null) {
            onReady(null)
            return
        }
        listeners.getOrPut(ref) { mutableListOf() }.add(onReady)
        if (!inFlight.add(ref)) return
        api.read("avatar", GroupManage.Requests.avatarRead(botId, roomId)) { r ->
            inFlight.remove(ref)
            val obj = (r as? DsbotApi.Result.Ok)?.value as? Json.Value.Object
            val image = (obj?.members?.get("image") as? Json.Value.StringValue)?.value?.takeIf { it.isNotBlank() }
            if (image != null) {
                // 照引用的当前值缓存：应答 ref 是该 Bot/群此刻的头像引用，可能与快照里的旧 ref 不同
                // （期间换过头像），以应答为准落缓存，旧 ref 不落（下次 state 刷新后自然作废）
                val actual = (obj?.members?.get("ref") as? Json.Value.StringValue)?.value?.takeIf { it.isNotBlank() } ?: ref
                if (cache.size > 200) cache.clear() // 粗粒度上限：防长期会话无界增长
                cache[actual] = image
            }
            val waiting = listeners.remove(ref).orEmpty()
            for (cb in waiting) cb(image)
        }
    }
}

/**
 * 头像位图：内嵌 image 优先，否则按 imageRef 经 avatar 端点解析（READS）；两者皆无时 null（回落色块）。
 * 只读端点，不违背所在页面的无写网络逻辑。
 */
@Composable
fun rememberAvatarImage(photo: String?, photoRef: String?, botId: String? = null, roomId: String? = null, api: ManageApi? = null) =
    if (photo != null) {
        rememberThumbnail(photo)
    } else if (photoRef != null) {
        var url by remember(photoRef) { mutableStateOf(AvatarRefCache.cached(photoRef)) }
        LaunchedEffect(photoRef) {
            AvatarRefCache.resolve(photoRef, botId, roomId, api) { url = it }
        }
        rememberThumbnail(url)
    } else {
        null
    }

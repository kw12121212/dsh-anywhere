package work.keepwriting.core

/**
 * 离线媒体队列模型（offline-media-outbox）：离线查看时排队的附件（图片/文件）与离线录音（语音）在队列行里的描述。
 * 媒体字节本身不进队列数据库，写在应用私有暂存目录的独立文件里（:app 的 OfflineMediaStore），行里只记文件名与字节数。
 */
enum class MediaKind { IMAGE, FILE, VOICE }

/**
 * 一条排队媒体。[name] 是界面显示名；[mediaType] 可空（文件类可能未知）；[fileName] 是暂存目录内的文件名；
 * [bytes] 是暂存文件的字节数（计入每源 512MiB 媒体上限）。
 */
data class QueuedMedia(
    val kind: MediaKind,
    val name: String,
    val mediaType: String?,
    val fileName: String,
    val bytes: Long,
)

object OfflineMedia {
    /** 序列化成 JSON 数组文本（存 send_queue.db 的 media 列）。 */
    fun encode(media: List<QueuedMedia>): String =
        Json.encode(Json.Value.Array(media.map { m ->
            Json.Value.Object(buildMap {
                put("kind", Json.Value.StringValue(m.kind.name))
                put("name", Json.Value.StringValue(m.name))
                m.mediaType?.let { put("mediaType", Json.Value.StringValue(it)) }
                put("fileName", Json.Value.StringValue(m.fileName))
                put("bytes", Json.Value.NumberValue(m.bytes.toString()))
            })
        }))

    /**
     * 从 media 列读回。空文本、非法 JSON、缺键、类型不符或本版本不认识的 kind 一律返回空表（persisted-enum-unknown-fails-safe）：
     * 不按残缺的媒体列表去补发。
     */
    fun decode(json: String?): List<QueuedMedia> {
        if (json.isNullOrBlank()) return emptyList()
        val array = Json.parse(json) as? Json.Value.Array ?: return emptyList()
        val out = ArrayList<QueuedMedia>(array.items.size)
        for (item in array.items) {
            val o = item as? Json.Value.Object ?: return emptyList()
            val kindName = (o.members["kind"] as? Json.Value.StringValue)?.value ?: return emptyList()
            val kind = MediaKind.values().firstOrNull { it.name == kindName } ?: return emptyList()
            val name = (o.members["name"] as? Json.Value.StringValue)?.value ?: return emptyList()
            val mediaType = (o.members["mediaType"] as? Json.Value.StringValue)?.value
            val fileName = (o.members["fileName"] as? Json.Value.StringValue)?.value ?: return emptyList()
            val bytesRaw = (o.members["bytes"] as? Json.Value.NumberValue)?.raw ?: return emptyList()
            val bytes = bytesRaw.toLongOrNull() ?: return emptyList()
            if (bytes < 0) return emptyList()
            out += QueuedMedia(kind, name, mediaType, fileName, bytes)
        }
        return out
    }

    /** 把用户给的显示名整理成可做文件名的一段：去掉路径分隔符与控制字符；空、'.'、'..' 回退 "file"。 */
    fun sanitizeFileName(name: String?): String {
        val cleaned = name.orEmpty().filter { ch -> ch != '/' && ch != '\\' && ch.code >= 0x20 && ch.code != 0x7F }.trim()
        return if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") "file" else cleaned
    }
}
